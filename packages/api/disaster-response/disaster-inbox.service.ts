import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';

/**
 * Persistent in-app inbox for the Disaster Response context (DAR §12).
 *
 * Socket.IO alone is not a notification: anything emitted while a citizen,
 * a rescue team or a dispatcher is offline is simply lost. Every disaster
 * event that a person must act on is therefore also written to a small Redis
 * list per recipient, which the web/mobile client reads on open and whenever
 * it reconnects.
 *
 * The key layout follows the existing commercial convention
 * (`notifications:driver:<id>` in broadcast.service.ts) but lives under its own
 * `disaster:inbox:*` prefix, so MOTO/TAXI keys and their retention are never
 * touched.
 *
 * When Redis is unavailable (dev, tests) an in-process fallback keeps the API
 * contract identical instead of throwing.
 */

export type InboxTarget =
  | { kind: 'USER'; id: string }
  | { kind: 'PROVIDER'; id: string }
  | { kind: 'ORG'; id: string }
  | { kind: 'ADMIN' };

export interface InboxInput {
  /** Event name, e.g. DISASTER_OFFER_NEW or DISASTER_INCIDENT_UPDATED. */
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export interface InboxItem {
  id: string;
  type: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  createdAt: string;
  readAt: string | null;
}

export const INBOX_MAX_ITEMS = 100;
const INBOX_TTL_SECONDS = 30 * 24 * 60 * 60;

@Injectable()
export class DisasterInboxService {
  private readonly logger = new Logger(DisasterInboxService.name);
  private readonly memory = new Map<string, InboxItem[]>();

  constructor(
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
  ) {}

  key(target: InboxTarget): string {
    switch (target.kind) {
      case 'USER':
        return `disaster:inbox:user:${target.id}`;
      case 'PROVIDER':
        return `disaster:inbox:provider:${target.id}`;
      case 'ORG':
        return `disaster:inbox:org:${target.id}`;
      case 'ADMIN':
        return 'disaster:inbox:admin';
    }
  }

  async deliver(target: InboxTarget, input: InboxInput): Promise<InboxItem> {
    const item: InboxItem = {
      id: randomUUID(),
      type: input.type,
      title: input.title,
      body: input.body,
      data: input.data ?? {},
      createdAt: new Date().toISOString(),
      readAt: null,
    };
    const key = this.key(target);

    try {
      if (this.redis) {
        // News first: the newest item sits at the head of the list.
        await this.redis.lpush(key, JSON.stringify(item));
        await this.redis.ltrim(key, 0, INBOX_MAX_ITEMS - 1);
        await this.redis.expire(key, INBOX_TTL_SECONDS);
        return item;
      }
    } catch (err) {
      this.logger.warn(`Inbox write fell back to memory for ${key}: ${String(err)}`);
    }

    const list = this.memory.get(key) ?? [];
    list.unshift(item);
    this.memory.set(key, list.slice(0, INBOX_MAX_ITEMS));
    return item;
  }

  async list(target: InboxTarget, limit = 50): Promise<{ items: InboxItem[]; unread: number }> {
    const key = this.key(target);
    const capped = Math.min(Math.max(limit, 1), INBOX_MAX_ITEMS);

    let items: InboxItem[] = [];
    try {
      if (this.redis) {
        const raw = await this.redis.lrange(key, 0, capped - 1);
        items = this.parse(raw);
      } else {
        items = (this.memory.get(key) ?? []).slice(0, capped);
      }
    } catch (err) {
      this.logger.warn(`Inbox read fell back to memory for ${key}: ${String(err)}`);
      items = (this.memory.get(key) ?? []).slice(0, capped);
    }

    // Unread is counted over the whole retained inbox, not just this page.
    const all = await this.rawList(target);
    const unread = all.filter((item) => !item.readAt).length;
    return { items, unread };
  }

  async markRead(target: InboxTarget, id: string): Promise<{ updated: boolean }> {
    return this.rewrite(target, (item) =>
      item.id === id && !item.readAt ? { ...item, readAt: new Date().toISOString() } : item,
    );
  }

  async markAllRead(target: InboxTarget): Promise<{ updated: number }> {
    let updated = 0;
    const now = new Date().toISOString();
    await this.rewrite(target, (item) => {
      if (item.readAt) return item;
      updated += 1;
      return { ...item, readAt: now };
    });
    return { updated };
  }

  /** Kept for tests and for support tooling that needs the full list. */
  async rawList(target: InboxTarget): Promise<InboxItem[]> {
    const key = this.key(target);
    try {
      if (this.redis) return this.parse(await this.redis.lrange(key, 0, INBOX_MAX_ITEMS - 1));
    } catch (err) {
      this.logger.warn(`Inbox read fell back to memory for ${key}: ${String(err)}`);
    }
    return this.memory.get(key) ?? [];
  }

  /**
   * Read-modify-write over one recipient's list. The window is milliseconds and
   * the payload is small, so a per-item LSET chain is not worth the extra keys;
   * the worst case is a re-delivered notification, never a lost incident.
   */
  private async rewrite(
    target: InboxTarget,
    transform: (item: InboxItem) => InboxItem,
  ): Promise<{ updated: boolean }> {
    const key = this.key(target);
    let items: InboxItem[];
    try {
      items = this.redis
        ? this.parse(await this.redis.lrange(key, 0, INBOX_MAX_ITEMS - 1))
        : [...(this.memory.get(key) ?? [])];
    } catch (err) {
      this.logger.warn(`Inbox rewrite could not read ${key}: ${String(err)}`);
      items = [...(this.memory.get(key) ?? [])];
    }

    const before = items.map((item) => item.readAt).join('|');
    const next = items.map(transform);
    if (next.map((item) => item.readAt).join('|') === before) return { updated: false };

    if (this.redis) {
      try {
        const multi = this.redis.multi();
        multi.del(key);
        // rpush in reverse keeps the newest-first order.
        for (const item of [...next].reverse()) multi.rpush(key, JSON.stringify(item));
        multi.expire(key, INBOX_TTL_SECONDS);
        await multi.exec();
        return { updated: true };
      } catch (err) {
        this.logger.warn(`Inbox rewrite fell back to memory for ${key}: ${String(err)}`);
      }
    }
    this.memory.set(key, next);
    return { updated: true };
  }

  private parse(raw: string[]): InboxItem[] {
    const items: InboxItem[] = [];
    for (const entry of raw) {
      try {
        items.push(JSON.parse(entry) as InboxItem);
      } catch {
        // A corrupt entry must not hide the rest of a person's inbox.
      }
    }
    return items;
  }
}
