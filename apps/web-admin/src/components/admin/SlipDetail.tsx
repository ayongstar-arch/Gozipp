'use client';

import React, { useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, HelpCircle, Copy } from 'lucide-react';
import SlipDecision from './SlipDecision';
import SlipImage from './SlipImage';
import { baht, checksOf, when, type Check, type SlipPayment } from './slipReview';

const ICONS: Record<Check['state'], React.ReactNode> = {
  ok: <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" aria-label="ผ่าน" />,
  warn: <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-label="ควรตรวจ" />,
  unknown: <HelpCircle className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" aria-label="ตรวจไม่ได้" />,
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex items-baseline justify-between gap-4 py-1.5"><dt className="shrink-0 text-slate-300">{label}</dt><dd className="min-w-0 break-words text-right font-semibold text-white">{children}</dd></div>;
}

/** The slip on the left, what was ordered and the decision on the right. */
export default function SlipDetail({ payment: p, onBack, onDone }: { payment: SlipPayment; onBack: () => void; onDone: (message: string) => void }) {
  const [copied, setCopied] = useState(false);
  const checks = checksOf(p);
  const amount = p.amountBaht.toFixed(2);
  const copy = () => navigator.clipboard?.writeText(amount).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => undefined);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]">
      <div className="min-w-0 space-y-3">
        <button type="button" onClick={onBack} className="flex min-h-[44px] items-center gap-2 text-sm font-bold text-slate-200 lg:hidden"><ArrowLeft className="h-5 w-5" /> กลับไปรายการ</button>
        <SlipImage paymentRef={p.paymentRef} attached={!!p.slipStatus} />
      </div>

      <div className="min-w-0 space-y-3">
        <section aria-label="คำสั่งซื้อ" className="rounded-2xl border border-white/10 bg-slate-900 px-4 py-3 text-sm">
          <h3 className="text-slate-300">สลิปต้องมียอดและผู้รับตรงกับนี้</h3>
          <div className="flex items-center justify-between gap-3">
            <p className="text-3xl font-black tabular-nums text-white">{baht(p.amountBaht)}</p>
            <button type="button" onClick={copy} className="flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/15 px-3 text-slate-100"><Copy className="h-4 w-4" /> {copied ? 'คัดลอกแล้ว' : 'คัดลอกยอด'}</button>
          </div>
          <dl className="mt-1 divide-y divide-white/10">
            <Row label="ผู้รับเงิน">{p.bank ? <>{p.bank.accountName}<span className="block font-normal text-slate-300">{p.bank.bankName}{p.bank.accountNo ? ` · ${p.bank.accountNo}` : ''}</span></> : '-'}</Row>
            <Row label="แพ็กเกจ">{p.packageId ?? '-'} · {p.passDays} วัน</Row>
            <Row label="ผู้ซื้อ">{p.passengerName} <span className="font-normal text-slate-300">{p.passengerPhone}</span></Row>
            <Row label={p.slipAt ? 'สั่งซื้อ / แนบสลิป' : 'สั่งซื้อ'}>{when(p.createdAt)}{p.slipAt ? ` / ${when(p.slipAt)}` : ''}</Row>
            {p.bankRef && <Row label="เลขโอนเข้า"><span className="break-all font-mono">{p.bankRef}</span></Row>}
            {p.refundRef && <Row label="เลขโอนคืน"><span className="break-all font-mono">{p.refundRef}</span></Row>}
            {p.rejectReason && <Row label="เหตุผล">{p.rejectReason}</Row>}
          </dl>
          <p className="pt-1 font-mono text-xs text-slate-400">{p.paymentRef}</p>
        </section>

        {p.status === 'PENDING' && checks.length > 0 && (
          <section aria-label="ระบบตรวจให้แล้ว" className="rounded-2xl border border-white/10 bg-slate-900 px-4 py-3 text-sm">
            <h3 className="text-slate-300">ระบบตรวจให้แล้ว</h3>
            <ul className="mt-1.5 space-y-1.5">
              {checks.map((c) => (
                <li key={c.label} className="flex gap-2.5">{ICONS[c.state]}<span className="min-w-0"><b className="text-white">{c.label}</b> <span className={c.state === 'warn' ? 'text-amber-200' : 'text-slate-300'}>{c.detail}</span></span></li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-300">QR ปลอมได้ และไม่บอกยอดเงิน ต้องดูเงินเข้าในแอปธนาคารทุกครั้ง</p>
          </section>
        )}

        <SlipDecision payment={p} onDone={onDone} />
      </div>
    </div>
  );
}
