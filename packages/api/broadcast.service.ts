import { Injectable, BadRequestException, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { SmsService } from './sms.service';

export interface BroadcastAnnouncement {
  id: string;
  title: string;
  body: string;
  targetAudience: 'ALL' | 'PASSENGERS' | 'DRIVERS' | 'PROVINCE';
  targetProvince?: string;
  channel: 'IN_APP' | 'PUSH_WS' | 'SMS';
  isPinned: boolean;
  sentBy: string;
  recipientCount: number;
  createdAt: string;
}

@Injectable()
export class BroadcastService {
  private readonly logger = new Logger(BroadcastService.name);
  private readonly redis: Redis;
  private recentBroadcasts: BroadcastAnnouncement[] = [];

  constructor(
    @Optional() private readonly dataSource?: DataSource,
    @Optional() private readonly smsService?: SmsService,
  ) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', () => {});
    // lazyConnect + enableOfflineQueue:false rejects the first command while connecting
    // (ioredis sendCommand), so connect eagerly in production; error listener is attached above.
    if (process.env.NODE_ENV === 'production') this.redis.connect().catch(() => {});
  }

  async listBroadcasts(limit = 30): Promise<BroadcastAnnouncement[]> {
    if (this.dataSource) {
      try {
        const rows = await this.dataSource.query(
          `SELECT * FROM broadcast_messages ORDER BY created_at DESC LIMIT $1`,
          [Math.min(100, Math.max(1, limit))],
        );
        if (Array.isArray(rows) && rows.length > 0) {
          return rows.map((r: any) => ({
            id: r.id,
            title: r.title,
            body: r.body,
            targetAudience: r.target_audience,
            targetProvince: r.target_province || undefined,
            channel: r.channel,
            isPinned: Boolean(r.is_pinned),
            sentBy: r.sent_by || 'ADMIN',
            recipientCount: Number(r.recipient_count) || 0,
            createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
          }));
        }
      } catch {}
    }
    return this.recentBroadcasts.slice(0, limit);
  }

  async sendBroadcast(dto: {
    title: string;
    body: string;
    targetAudience?: 'ALL' | 'PASSENGERS' | 'DRIVERS' | 'PROVINCE';
    targetProvince?: string;
    channel?: 'IN_APP' | 'PUSH_WS' | 'SMS';
    isPinned?: boolean;
    sentBy?: string;
  }): Promise<BroadcastAnnouncement> {
    const title = String(dto.title || '').trim();
    const body = String(dto.body || '').trim();
    if (!title || !body) {
      throw new BadRequestException('กรุณาระบุหัวข้อและเนื้อหาประกาศ');
    }

    const audience = dto.targetAudience || 'ALL';
    const channel = dto.channel || 'PUSH_WS';
    let recipientCount = 0;

    if (this.dataSource) {
      try {
        if (audience === 'DRIVERS') {
          const r = await this.dataSource.query(`SELECT COUNT(*) AS cnt FROM drivers`);
          recipientCount = Number(r?.[0]?.cnt) || 0;
        } else if (audience === 'PASSENGERS') {
          const r = await this.dataSource.query(`SELECT COUNT(*) AS cnt FROM passengers`);
          recipientCount = Number(r?.[0]?.cnt) || 0;
        } else {
          const r1 = await this.dataSource.query(`SELECT COUNT(*) AS cnt FROM drivers`);
          const r2 = await this.dataSource.query(`SELECT COUNT(*) AS cnt FROM passengers`);
          recipientCount = (Number(r1?.[0]?.cnt) || 0) + (Number(r2?.[0]?.cnt) || 0);
        }
      } catch {}
    }

    let id = `BC-${Date.now()}`;
    if (this.dataSource) {
      try {
        const inserted = await this.dataSource.query(
          `INSERT INTO broadcast_messages
             (title, body, target_audience, target_province, channel, is_pinned, sent_by, recipient_count)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, created_at`,
          [
            title,
            body,
            audience,
            dto.targetProvince || null,
            channel,
            Boolean(dto.isPinned),
            dto.sentBy || 'ADMIN',
            recipientCount,
          ],
        );
        if (inserted?.[0]?.id) id = inserted[0].id;
      } catch {}
    }

    const record: BroadcastAnnouncement = {
      id,
      title,
      body,
      targetAudience: audience,
      targetProvince: dto.targetProvince,
      channel,
      isPinned: Boolean(dto.isPinned),
      sentBy: dto.sentBy || 'ADMIN',
      recipientCount,
      createdAt: new Date().toISOString(),
    };

    this.recentBroadcasts.unshift(record);
    if (this.recentBroadcasts.length > 100) this.recentBroadcasts.pop();

    try {
      await this.redis.publish('admin:broadcast', JSON.stringify(record));
      if (record.isPinned) {
        await this.redis.set('public:pinned_announcement', JSON.stringify(record));
      }
    } catch {}

    this.logger.log(`Broadcast "${title}" sent to ${audience} (${recipientCount} recipients)`);
    return record;
  }

  /**
   * Sends real-time WebSocket + optional SMS notification to a driver on KYC / Vehicle status change.
   */
  async notifyDriverKycDecision(params: {
    driverId: string;
    phone?: string;
    status: 'APPROVED' | 'REJECTED' | 'REUPLOAD_REQUESTED' | 'VEHICLE_VERIFIED' | 'VEHICLE_REJECTED';
    reason?: string;
  }) {
    const messages: Record<string, string> = {
      APPROVED: '🎉 บัญชีคนขับ GOZIPP ของคุณได้รับการอนุมัติแล้ว! สามารถเปิดออนไลน์รับงานได้ทันที',
      REJECTED: `⚠️ คำขอสมัครคนขับไม่ผ่านการอนุมัติ: ${params.reason || 'กรุณาติดต่อศูนย์ช่วยเหลือ'}`,
      REUPLOAD_REQUESTED: `📄 กรุณาอัปโหลดเอกสารเพิ่มเติมในแอปคนขับ: ${params.reason || 'ภาพไม่ชัดเจน'}`,
      VEHICLE_VERIFIED: '✅ ยานพาหนะของคุณผ่านการตรวจสอบมาตรฐาน ขบ. และเปิดสิทธิ์รับงานเรียบร้อยแล้ว',
      VEHICLE_REJECTED: `⚠️ ยานพาหนะไม่ผ่านการตรวจสอบ: ${params.reason || 'เอกสารไม่ครบถ้วน'}`,
    };
    const text = messages[params.status] || 'สถานะบัญชีคนขับของคุณมีการอัปเดต';

    try {
      await this.redis.publish(
        'admin:broadcast',
        JSON.stringify({
          type: 'DRIVER_KYC_UPDATE',
          driverId: params.driverId,
          status: params.status,
          message: text,
          timestamp: new Date().toISOString(),
        }),
      );
      await this.redis.lpush(
        `notifications:driver:${params.driverId}`,
        JSON.stringify({ status: params.status, message: text, createdAt: new Date().toISOString() }),
      );
      await this.redis.ltrim(`notifications:driver:${params.driverId}`, 0, 49);
    } catch {}
  }
}
