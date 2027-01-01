import { Controller, Post, Get, Body, Query, UseGuards, Req, Logger, Headers, Param, HttpCode } from '@nestjs/common';
import { CreditService } from './credit.service';
import { CreateTopupIntentDto, ConfirmTopupDto } from './dtos';
import { AuthGuard } from './common/guards';

@Controller('credit')
export class CreditController {
  private readonly logger = new Logger(CreditController.name);

  constructor(private readonly creditService: CreditService) {}

  @Get('balance')
  @UseGuards(AuthGuard)
  async getBalance(@Req() req: any) {
    const balance = await this.creditService.getBalance(req.user.sub);
    return { passengerId: req.user.sub, balance };
  }

  @Get('history')
  @UseGuards(AuthGuard)
  async getHistory(@Req() req: any, @Query('limit') limit = '20') {
    return this.creditService.getTransactionHistory(req.user.sub, parseInt(limit));
  }

  @Get('packages')
  @UseGuards(AuthGuard)
  getPackages(@Req() req: any) {
    return { packages: this.creditService.listTopupPackages(req.user.sub) };
  }

  @Get('topup/:paymentRef')
  @UseGuards(AuthGuard)
  async getTopupStatus(@Req() req: any, @Param('paymentRef') paymentRef: string) {
    return this.creditService.getTopupStatus(req.user.sub, paymentRef);
  }

  @Post('topup')
  @UseGuards(AuthGuard)
  async topup(@Req() req: any, @Body() body: CreateTopupIntentDto, @Headers('idempotency-key') idempotencyKey?: string) {
    return this.creditService.requestTopup(req.user.sub, body, idempotencyKey);
  }

  @Post('topup/confirm')
  @UseGuards(AuthGuard)
  async confirmTopup(@Req() req: any, @Body() body: ConfirmTopupDto) {
    return this.creditService.confirmTopup(req.user.sub, body.paymentRef);
  }

  /**
   * WEBHOOK: Receive callback from Payment Gateway (e.g., GBPrimePay, Omise)
   * URL: POST /api/credit/webhook
   * This logic is critical for Production.
   */
  /**
   * Omise (Opn) webhook. Register https://<api-host>/api/v1/credit/webhook/omise in the Omise dashboard.
   * Signature-checked with OMISE_WEBHOOK_SECRET, then the charge is re-fetched from Omise.
   */
  @Post('webhook/omise')
  @HttpCode(200)
  async omiseWebhook(
    @Req() req: any,
    @Headers('omise-signature') signature: string,
    @Headers('omise-signature-timestamp') timestamp: string,
  ) {
    return this.creditService.handleOmiseWebhook(req.rawBody, signature, timestamp);
  }

  /**
   * Stripe webhook. Register https://<api-host>/api/v1/credit/webhook/stripe in the Stripe Dashboard with the events
   * payment_intent.succeeded / payment_failed / canceled and refund.created / updated / failed.
   */
  @Post('webhook/stripe')
  @HttpCode(200)
  async stripeWebhook(@Req() req: any, @Headers('stripe-signature') signature: string) {
    return this.creditService.handleStripeWebhook(req.rawBody, signature);
  }

  @Post('webhook')
  async paymentWebhook(@Body() payload: any, @Headers('x-signature') signature: string) {
    this.logger.log(`Received Payment Webhook: ${JSON.stringify(payload)}`);
    return this.creditService.processPaymentWebhook(payload, signature);
  }
}
