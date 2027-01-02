import { Body, Controller, Get, Param, Post, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { AuthGuard, RolesGuard } from './common/guards';
import { Roles } from './common/decorators';
import { AdminAction, AuditLogService } from './common/audit-log.service';
import { BankTransferService } from './bank-transfer.service';
import { AdminBankAccountDto, AdminBankApproveDto, AdminBankRefundDto, AdminBankRejectDto } from './dtos';

@Controller('passenger/pass/bank-payment')
@UseGuards(AuthGuard, RolesGuard)
@Roles('PASSENGER')
export class PassengerBankTransferController {
  constructor(private readonly transfers: BankTransferService) {}

  @Get()
  current(@Req() req: any) {
    return this.transfers.passengerPayment(req.user.sub);
  }

  @Get(':paymentRef')
  one(@Req() req: any, @Param('paymentRef') paymentRef: string) {
    return this.transfers.passengerPayment(req.user.sub, paymentRef);
  }

  @Post(':paymentRef/slip')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  slip(@Req() req: any, @Param('paymentRef') paymentRef: string, @UploadedFile() file: Express.Multer.File) {
    return this.transfers.submitSlip(req.user.sub, paymentRef, file);
  }
}

const mask = (v?: string | null) => (v ? `***${v.slice(-4)}` : null);

@Controller('admin/bank-transfer')
@UseGuards(AuthGuard, RolesGuard)
@Roles('FINANCE', 'SUPER_ADMIN')
export class AdminBankTransferController {
  constructor(
    private readonly transfers: BankTransferService,
    private readonly audit: AuditLogService,
  ) {}

  @Get('account')
  account() {
    return this.transfers.account();
  }

  /** Decides where customers' money goes, so only the owner may change it, and never without an audit entry. */
  @Post('account')
  @Roles('SUPER_ADMIN')
  async saveAccount(@Body() body: AdminBankAccountDto, @Req() req: any) {
    const next = this.transfers.checkAccount(body);
    await this.log(req, AdminAction.CONFIG_CHANGED, 'BANK_RECEIVING_ACCOUNT', 'current', {
      promptpay: mask(next.promptpayId), accountNo: mask(next.accountNo), bankName: next.bankName,
      accountName: next.accountName, salesOpen: next.salesOpen,
    });
    return this.transfers.saveAccount(next, this.actor(req));
  }

  @Get('summary')
  summary() {
    return this.transfers.summary();
  }

  @Get('payments')
  payments(@Query('view') view?: string) {
    return this.transfers.list(view === 'done' ? 'done' : 'review');
  }

  @Get('payments/:paymentRef/slip')
  slip(@Param('paymentRef') paymentRef: string) {
    return this.transfers.slipImage(paymentRef);
  }

  @Post('payments/:paymentRef/approve')
  async approve(@Param('paymentRef') paymentRef: string, @Body() body: AdminBankApproveDto, @Req() req: any) {
    await this.log(req, AdminAction.WALLET_ADJUSTMENT, 'PAYMENT_TOPUP', paymentRef, { action: 'BANK_APPROVE_REQUESTED', bankRef: body.bankRef });
    return this.transfers.approve({ paymentRef, bankRef: body.bankRef, actor: this.actor(req) });
  }

  @Post('payments/:paymentRef/reject')
  async reject(@Param('paymentRef') paymentRef: string, @Body() body: AdminBankRejectDto, @Req() req: any) {
    await this.log(req, AdminAction.WALLET_ADJUSTMENT, 'PAYMENT_TOPUP', paymentRef, {
      action: body.final ? 'BANK_REJECT_REQUESTED' : 'BANK_NEW_SLIP_REQUESTED', reason: body.reason });
    return this.transfers.reject({ paymentRef, reason: body.reason, final: body.final, actor: this.actor(req) });
  }

  @Post('payments/:paymentRef/refund')
  async refund(@Param('paymentRef') paymentRef: string, @Body() body: AdminBankRefundDto, @Req() req: any) {
    await this.log(req, AdminAction.WALLET_ADJUSTMENT, 'PAYMENT_TOPUP', paymentRef, {
      action: 'BANK_REFUND_REQUESTED', bankRef: body.bankRef, reason: body.reason });
    return this.transfers.refund({ paymentRef, bankRef: body.bankRef, reason: body.reason, actor: this.actor(req) });
  }

  private actor(req: any): string {
    return req.user?.username || req.user?.id || req.user?.sub || 'ADMIN';
  }

  /** Written first and failing closed: no entry, no change. */
  private log(req: any, action: any, resourceType: string, resourceId: string, metadata: object) {
    return this.audit.log(
      {
        actorId: req.user?.id,
        actorRole: req.user?.role || req.user?.roles?.[0] || 'ADMIN',
        action, resourceType, resourceId, metadata, ipAddress: req.ip,
      },
      { failClosed: true },
    );
  }
}
