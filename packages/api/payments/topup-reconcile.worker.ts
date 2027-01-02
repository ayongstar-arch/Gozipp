import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { CreditService } from '../credit.service';
import { PassengerPassService } from '../passenger-pass.service';
import { PassengerPushService } from '../passenger-push.service';

/**
 * Safety net for lost webhooks: every minute, on one instance only (Redis lock), asks Omise / Stripe about
 * payments that are still PENDING and closes Stripe QRs that ran out of time. Settling is idempotent, so racing the webhook cannot credit twice.
 * Also reminds passengers whose GOZIPP Pass is about to end.
 * TOPUP_RECONCILE_WORKER=false turns it off.
 */
@Injectable()
export class TopupReconcileWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TopupReconcileWorker.name);
  private readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true, maxRetriesPerRequest: 1 });
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly creditService: CreditService,
    @Optional() private readonly passes?: PassengerPassService,
    @Optional() private readonly push?: PassengerPushService,
  ) {}

  onModuleInit() {
    if (process.env.TOPUP_RECONCILE_WORKER === 'false') return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.redis.disconnect();
  }

  async tick() {
    try {
      const got = await this.redis.set('lock:topup-reconcile-worker', '1', 'EX', 55, 'NX');
      if (!got) return;
      const { checked, settled } = await this.creditService.reconcilePendingPayments();
      if (settled) this.logger.log(`Recovered ${settled} payment(s) out of ${checked} pending`);
      if (this.passes && this.push) {
        for (const r of await this.passes.claimExpiryReminders()) await this.push.notifyPassExpiring(r.passengerId, r.onTrial);
      }
    } catch (err: any) {
      this.logger.warn(`Top-up reconcile failed: ${err?.message || err}`);
    }
  }
}
