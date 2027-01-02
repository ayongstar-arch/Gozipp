import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import { S3Service } from './common/s3.service';
import { sniffFile } from './common/file-validation';
import { CreditService } from './credit.service';
import { PassengerPushService } from './passenger-push.service';
import { BANK_PROVIDER, normalizeBankRef, normalizePromptPayId, readBankAccounts } from './payments/bank-account';
import { qrDataUrl } from './payments/promptpay';
import { readSlipQr, SlipQr } from './payments/slip-qr';
import { checkTransferTime } from './payments/slip-time';
import { stripeSelected } from './payments/stripe';
import { omiseEnabled } from './payments/omise';

const MAX_SLIPS = 5;
const USED_SLIP = 'สลิปนี้เคยแนบกับรายการซื้อแล้ว กรุณาแนบสลิปของการโอนครั้งนี้';
const isDuplicate = (err: any) => (err?.code ?? err?.driverError?.code) === '23505';

/** The newest slip of a payment row `pt`. */
const LAST_SLIP = `LEFT JOIN LATERAL (
  SELECT s.status AS slip_status, s.reject_reason, s.created_at AS slip_at, s.sha256, s.file_key,
         s.qr_kind, s.sending_bank, s.trans_ref
    FROM payment_slips s WHERE s.payment_ref = pt.payment_ref ORDER BY s.created_at DESC LIMIT 1) s ON TRUE`;

/**
 * GOZIPP Pass paid straight into GOZIPP's own account: the passenger attaches the transfer slip and staff compare it
 * with the money in the bank. A slip is only a claim; days are added by approve(), never by uploading one.
 */
@Injectable()
export class BankTransferService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly credits: CreditService,
    private readonly storage: S3Service,
    @Optional() private readonly push?: PassengerPushService,
  ) {}

  // --- Passenger ---

  /** One bank payment of this passenger, or with no `paymentRef` the one they should come back to. */
  async passengerPayment(passengerId: string, paymentRef?: string) {
    const [row] = await this.dataSource.query(
      `SELECT pt.payment_ref, pt.status, pt.amount_baht, pt.pass_days, pt.provider_payload, pt.created_at, s.*
         FROM payment_transactions pt ${LAST_SLIP}
        WHERE pt.passenger_id = $1 AND pt.provider_name = '${BANK_PROVIDER}'
          AND (CASE WHEN $2::text IS NULL
                    THEN pt.created_at > NOW() - (CASE WHEN s.slip_status IS NULL THEN INTERVAL '1 day' ELSE INTERVAL '7 days' END)
                    ELSE pt.payment_ref = $2 END)
        ORDER BY (pt.status = 'PENDING' AND s.slip_status = 'SUBMITTED') DESC NULLS LAST, pt.created_at DESC
        LIMIT 1`,
      [passengerId, paymentRef ?? null],
    );
    if (!row) {
      if (paymentRef) throw new NotFoundException('ไม่พบรายการชำระเงินนี้');
      return { payment: null };
    }
    if (!paymentRef && !['PENDING', 'FAILED'].includes(row.status)) return { payment: null };
    const payload = row.provider_payload || {};
    return {
      payment: {
        paymentRef: row.payment_ref,
        status: row.status,
        amount: Number(row.amount_baht),
        passDays: Number(row.pass_days) || 0,
        providerName: BANK_PROVIDER,
        qrImageUrl: row.status === 'PENDING' && payload.qrData ? await qrDataUrl(payload.qrData) : null,
        bank: payload.bank ?? null,
        createdAt: row.created_at,
        slip: row.slip_status ? { status: row.slip_status, reason: row.reject_reason, at: row.slip_at } : null,
        rejectReason: row.status === 'FAILED' ? payload.reason ?? null : null,
      },
    };
  }

  async submitSlip(passengerId: string, paymentRef: string, file?: Express.Multer.File) {
    const kind = file?.buffer?.length ? sniffFile(file.buffer, ['jpg', 'png', 'webp']) : null;
    if (!kind) throw new BadRequestException('กรุณาแนบรูปสลิปเป็นไฟล์ JPG, PNG หรือ WebP');
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');

    await this.assertSlipAllowed(this.dataSource, passengerId, paymentRef, sha256); // before storing anything
    const qr = await readSlipQr(file.buffer);
    if (qr.kind === 'PAYMENT') throw new BadRequestException('รูปนี้เป็น QR สำหรับจ่ายเงิน ไม่ใช่สลิป กรุณาแนบสลิปหลังโอนแล้ว');
    await this.assertTransferUnused(this.dataSource, paymentRef, qr);
    const fileKey = await this.storage.uploadFile(file, 'slips', kind.mime, kind.ext, true);
    try {
      await this.credits.withPaymentLock('payment_ref = $1', paymentRef, async (runner) => {
        await this.assertSlipAllowed(runner, passengerId, paymentRef, sha256); // again, now nobody else can change it
        await this.assertTransferUnused(runner, paymentRef, qr);
        await runner.query(
          `INSERT INTO payment_slips (payment_ref, passenger_id, file_key, sha256, qr_kind, sending_bank, trans_ref) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [paymentRef, passengerId, fileKey, sha256, qr.kind, qr.sendingBank ?? null, qr.transRef ?? null],
        );
      });
    } catch (err) {
      if (isDuplicate(err)) throw new BadRequestException(USED_SLIP);
      throw err;
    }
    return this.passengerPayment(passengerId, paymentRef);
  }

  private async assertSlipAllowed(runner: { query: DataSource['query'] }, passengerId: string, paymentRef: string, sha256: string) {
    const [row] = await runner.query(
      `SELECT pt.status,
              (SELECT COUNT(*)::int FROM payment_slips WHERE payment_ref = pt.payment_ref) AS slips,
              EXISTS (SELECT 1 FROM payment_slips WHERE payment_ref = pt.payment_ref AND status = 'SUBMITTED') AS waiting,
              EXISTS (SELECT 1 FROM payment_slips WHERE sha256 = $3 AND (status <> 'REJECTED' OR payment_ref = pt.payment_ref)) AS used
         FROM payment_transactions pt
        WHERE pt.payment_ref = $1 AND pt.passenger_id = $2 AND pt.provider_name = '${BANK_PROVIDER}'`,
      [paymentRef, passengerId, sha256],
    );
    if (!row) throw new NotFoundException('ไม่พบรายการชำระเงินนี้');
    if (row.status !== 'PENDING') throw new BadRequestException('รายการนี้ตรวจสอบเสร็จแล้ว จึงแนบสลิปเพิ่มไม่ได้');
    if (row.waiting) throw new BadRequestException('แนบสลิปแล้ว กรุณารอเจ้าหน้าที่ตรวจสอบ');
    if (row.used) throw new BadRequestException(USED_SLIP);
    if (row.slips >= MAX_SLIPS) throw new BadRequestException('แนบสลิปครบจำนวนครั้งแล้ว กรุณาติดต่อฝ่ายบริการลูกค้า');
  }

  /** One transfer, one purchase, even when the picture was cropped or saved again. */
  private async assertTransferUnused(runner: { query: DataSource['query'] }, paymentRef: string, qr: SlipQr) {
    if (qr.kind !== 'SLIP') return;
    const [row] = await runner.query(
      `SELECT EXISTS (SELECT 1 FROM payment_slips WHERE sending_bank = $2 AND UPPER(trans_ref) = UPPER($3)
                         AND payment_ref <> $1 AND status <> 'REJECTED')
           OR EXISTS (SELECT 1 FROM payment_transactions WHERE bank_ref = $4 AND payment_ref <> $1) AS used`,
      [paymentRef, qr.sendingBank, qr.transRef, normalizeBankRef(qr.transRef)],
    );
    if (row.used) throw new BadRequestException(USED_SLIP);
  }

  // --- Staff ---

  async account() {
    const history = await readBankAccounts(this.dataSource, 6);
    const staff: { id: string; username: string }[] = history.length
      ? await this.dataSource.query(`SELECT id::text, username FROM admins WHERE id::text = ANY($1)`, [history.map((h) => h.savedBy)])
      : [];
    for (const h of history) h.savedBy = staff.find((a) => a.id === h.savedBy)?.username ?? h.savedBy;
    return {
      account: history[0] ?? null,
      history: history.slice(1),
      // While a payment gateway is switched on, purchases go there and this account is not used.
      gateway: stripeSelected() ? 'STRIPE' : omiseEnabled() ? 'OMISE' : null,
    };
  }

  /** Checked values ready to be saved. Kept apart from saving so the change is audited before it takes effect. */
  checkAccount(p: { promptpayId: string; bankName: string; accountName: string; accountNo?: string; salesOpen: boolean }) {
    const promptpayId = normalizePromptPayId(p.promptpayId);
    if (!promptpayId) throw new BadRequestException('พร้อมเพย์ต้องเป็นเบอร์มือถือ 10 หลัก หรือเลข 13 หลักที่ผูกกับบัญชี');
    const accountNo = (p.accountNo || '').replace(/[\s-]/g, '');
    if (accountNo && !/^\d{10,15}$/.test(accountNo)) throw new BadRequestException('เลขบัญชีต้องเป็นตัวเลข 10–15 หลัก');
    return { promptpayId, accountNo: accountNo || null, bankName: p.bankName.trim(), accountName: p.accountName.trim(), salesOpen: p.salesOpen };
  }

  async saveAccount(a: ReturnType<BankTransferService['checkAccount']>, actor: string) {
    await this.dataSource.query(
      `INSERT INTO bank_receiving_accounts (promptpay_id, bank_name, account_name, account_no, sales_open, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [a.promptpayId, a.bankName, a.accountName, a.accountNo, a.salesOpen, actor],
    );
    return this.account();
  }

  /** What the menu badge and the top of the review page show. */
  async summary() {
    const [[slips], [today], [account]] = await Promise.all([
      this.dataSource.query(`SELECT COUNT(*)::int AS waiting, MIN(created_at) AS oldest FROM payment_slips WHERE status = 'SUBMITTED'`),
      this.dataSource.query(
        `SELECT COUNT(*)::int AS n, COALESCE(SUM(amount_baht), 0) AS baht FROM payment_transactions
          WHERE provider_name = '${BANK_PROVIDER}' AND status = 'CONFIRMED'
            AND confirmed_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Bangkok') AT TIME ZONE 'Asia/Bangkok'`),
      readBankAccounts(this.dataSource),
    ]);
    return {
      waiting: slips.waiting, oldestAt: slips.oldest, approvedToday: today.n, bahtToday: Number(today.baht),
      salesOpen: Boolean(account?.salesOpen),
    };
  }

  async list(view: 'review' | 'done') {
    const rows = await this.dataSource.query(
      `SELECT pt.payment_ref, pt.status, pt.amount_baht, pt.pass_days, pt.pass_package_id, pt.bank_ref, pt.provider_payload,
              pt.created_at, pt.confirmed_at, p.name, p.phone, s.slip_status, s.reject_reason, s.slip_at,
              s.qr_kind, s.sending_bank, s.trans_ref,
              EXISTS (SELECT 1 FROM payment_slips o WHERE o.payment_ref <> pt.payment_ref
                         AND (o.sha256 = s.sha256 OR (o.sending_bank = s.sending_bank AND UPPER(o.trans_ref) = UPPER(s.trans_ref)))) AS seen_before,
              (SELECT COUNT(*)::int FROM payment_slips r WHERE r.passenger_id = pt.passenger_id AND r.status = 'REJECTED'
                         AND r.created_at > NOW() - INTERVAL '30 days') AS rejected_slips
         FROM payment_transactions pt
         LEFT JOIN passengers p ON p.id = pt.passenger_id ${LAST_SLIP}
        WHERE pt.provider_name = '${BANK_PROVIDER}'
          AND ${view === 'review'
            ? `pt.status = 'PENDING' AND (s.slip_status IS NOT NULL OR pt.created_at > NOW() - INTERVAL '7 days')`
            : `pt.status <> 'PENDING'`}
        ORDER BY ${view === 'review' ? `(s.slip_status = 'SUBMITTED') DESC NULLS LAST, COALESCE(s.slip_at, pt.created_at)` : 'pt.updated_at DESC'}
        LIMIT 100`,
    );
    return {
      payments: rows.map((r: any) => ({
        paymentRef: r.payment_ref,
        status: r.status,
        amountBaht: Number(r.amount_baht),
        passDays: Number(r.pass_days) || 0,
        packageId: r.pass_package_id,
        passengerName: r.name || 'ผู้โดยสาร',
        passengerPhone: r.phone || '-',
        bank: r.provider_payload?.bank ?? null,
        bankRef: r.bank_ref,
        refundRef: r.provider_payload?.refund?.bankRef ?? null,
        slipStatus: r.slip_status,
        slipAt: r.slip_at,
        rejectReason: r.provider_payload?.reason ?? r.reject_reason ?? null,
        slipQr: r.slip_status ? this.slipQrView(r) : null,
        rejectedSlips: r.rejected_slips,
        seenBefore: Boolean(r.seen_before),
        createdAt: r.created_at,
        confirmedAt: r.confirmed_at,
      })),
    };
  }

  private slipQrView(r: any) {
    const { time, warning } = checkTransferTime(r.sending_bank, r.trans_ref, new Date(r.created_at), new Date(r.slip_at));
    return {
      kind: r.qr_kind, bank: r.sending_bank, transRef: normalizeBankRef(r.trans_ref),
      transferredAt: time?.from ?? null, dateOnly: time?.dateOnly ?? false, timeWarning: warning,
    };
  }

  async slipImage(paymentRef: string) {
    const [slip] = await this.dataSource.query(
      `SELECT file_key FROM payment_slips WHERE payment_ref = $1 ORDER BY created_at DESC LIMIT 1`, [paymentRef]);
    if (!slip) throw new NotFoundException('รายการนี้ยังไม่ได้แนบสลิป');
    const data = await this.storage.readFile(slip.file_key);
    const kind = sniffFile(data, ['jpg', 'png', 'webp']);
    if (!kind) throw new NotFoundException('เปิดไฟล์สลิปไม่ได้');
    return { dataUrl: `data:${kind.mime};base64,${data.toString('base64')}` };
  }

  approve(p: { paymentRef: string; bankRef: string; actor: string }) {
    return this.credits.approveBankPayment({ ...p, bankRef: this.bankRef(p.bankRef) });
  }

  /** `final` closes the purchase; otherwise the passenger may attach another slip to the same payment. */
  async reject(p: { paymentRef: string; reason: string; final: boolean; actor: string }) {
    const payment = await this.credits.withPaymentLock('payment_ref = $1', p.paymentRef, async (runner, row) => {
      if (row.provider_name !== BANK_PROVIDER || row.status !== 'PENDING') throw new BadRequestException('รายการนี้ไม่ได้รอตรวจสอบแล้ว');
      const changed = await runner.query(
        `WITH u AS (UPDATE payment_slips SET status = 'REJECTED', reject_reason = $2, decided_by = $3, decided_at = NOW()
                     WHERE payment_ref = $1 AND status = 'SUBMITTED' RETURNING 1) SELECT COUNT(*)::int AS n FROM u`,
        [p.paymentRef, p.reason, p.actor],
      );
      if (!p.final && !changed[0].n) throw new BadRequestException('รายการนี้ไม่มีสลิปที่รอตรวจสอบ');
      if (p.final) {
        await runner.query(
          `UPDATE payment_transactions SET status = 'FAILED', updated_at = NOW(),
                  provider_payload = COALESCE(provider_payload, '{}'::jsonb) || $2::jsonb WHERE payment_ref = $1`,
          [p.paymentRef, JSON.stringify({ rejectedBy: p.actor, reason: p.reason, rejectedAt: new Date().toISOString() })],
        );
      }
      return row;
    });
    if (!payment) throw new NotFoundException('ไม่พบรายการชำระเงินนี้');
    void this.push?.notifySlipRejected(payment.passenger_id, p.paymentRef, p.final)?.catch(() => undefined);
    return { success: true, message: p.final ? 'ปฏิเสธรายการแล้ว' : 'แจ้งให้ผู้โดยสารแนบสลิปใหม่แล้ว' };
  }

  /** Staff have already sent the money back from the bank; this records it and takes the days back. */
  refund(p: { paymentRef: string; bankRef: string; reason: string; actor: string }) {
    return this.credits.recordBankRefund({ ...p, bankRef: this.bankRef(p.bankRef) });
  }

  private bankRef(raw: string) {
    const ref = normalizeBankRef(raw);
    if (!ref) throw new BadRequestException('กรุณาใส่เลขอ้างอิงการโอนตัวเต็ม (ตัวเลขหรือตัวอักษรอังกฤษ 10–40 ตัว)');
    return ref;
  }
}
