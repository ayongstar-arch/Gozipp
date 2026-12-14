import { Injectable, Logger } from '@nestjs/common';
import { DisasterResponseGateway } from './disaster-response.gateway';
import { DisasterInboxService, InboxTarget } from './disaster-inbox.service';
import { IncidentView } from './disaster-incident.service';

/**
 * Realtime + in-app notification fan-out for the disaster context (DAR §12).
 *
 * Two channels, one call:
 *   1. socket — instant, only reaches a client that is online;
 *   2. inbox  — persisted per recipient, so a citizen who closed the app or a
 *      team that was offline still sees the request/offer when they open it.
 *
 * Socket-only delivery was the gap: an incident filed while the rescue desk was
 * offline produced no notification anyone could act on.
 *
 * Scope note: PushService only exposes the MOTO-specific `notifyJobOffer(...)`
 * and SmsService only exposes `sendOtp(...)`; changing either is a commercial
 * core change, so disaster delivery stays web/in-app (socket + inbox) as
 * approved. Web Push for a closed browser tab is a separate decision.
 */
@Injectable()
export class DisasterNotifyService {
  private readonly logger = new Logger(DisasterNotifyService.name);

  constructor(
    private readonly gateway: DisasterResponseGateway,
    private readonly inbox: DisasterInboxService,
  ) {}

  /* ------------------------------------------------------------- helpers */

  private adminAndOrg(orgId: string | null | undefined): string[] {
    const rooms = ['disaster:admin'];
    if (orgId) rooms.push(`disaster:org:${orgId}`);
    return rooms;
  }

  private targets(orgId: string | null | undefined): InboxTarget[] {
    const list: InboxTarget[] = [{ kind: 'ADMIN' }];
    if (orgId) list.push({ kind: 'ORG', id: orgId });
    return list;
  }

  /**
   * Fan out to socket rooms and inboxes at the same time. A delivery failure
   * must never fail the business call that produced the incident.
   */
  private async fanOut(params: {
    rooms: string[];
    event: string;
    payload: Record<string, unknown>;
    inboxes: Array<{ target: InboxTarget; type: string; title: string; body: string }>;
  }): Promise<void> {
    this.gateway.emitMany(params.rooms, params.event, {
      ...params.payload,
      occurredAt: new Date().toISOString(),
    });

    await Promise.all(
      params.inboxes.map(async ({ target, type, title, body }) => {
        try {
          await this.inbox.deliver(target, { type, title, body, data: params.payload });
        } catch (err) {
          this.logger.warn(`Inbox delivery failed (${type}): ${String(err)}`);
        }
      }),
    );
  }

  /** Human labels keep the inbox readable without a client-side state table. */
  private stateLabel(state: string): string {
    const labels: Record<string, string> = {
      NEW: 'รับเรื่องแล้ว รอเจ้าหน้าที่ตรวจสอบ',
      VERIFIED: 'เจ้าหน้าที่ตรวจสอบเหตุแล้ว',
      ASSIGNED: 'มอบหมายทีมช่วยเหลือแล้ว',
      EN_ROUTE: 'ทีมกำลังเดินทางไป',
      IN_PROGRESS: 'ทีมถึงพื้นที่และกำลังช่วยเหลือ',
      COMPLETED: 'ช่วยเหลือสำเร็จ',
      CLOSED: 'ปิดเหตุแล้ว',
      REFERRED: 'ส่งต่อหน่วยงานที่เกี่ยวข้อง',
      CANCELLED: 'ยกเลิกคำขอแล้ว',
      ABORTED: 'ทีมยุติภารกิจ',
    };
    return labels[state] ?? state;
  }

  /* ------------------------------------------------------------ incidents */

  /** DAR §14: nothing may claim "help is coming" before a team has accepted. */
  async incidentCreated(incident: IncidentView): Promise<void> {
    const hasVulnerable =
      incident.vulnerable.elderly +
        incident.vulnerable.children +
        incident.vulnerable.disabled +
        incident.vulnerable.medical >
      0;

    const payload = {
      incidentId: incident.id,
      category: incident.category,
      priority: incident.priority,
      incidentState: incident.incidentState,
      affectedCount: incident.affectedCount,
      hasVulnerable,
    };

    const inboxes = this.targets(incident.organizationId).map((target) => ({
      target,
      type: 'DISASTER_INCIDENT_CREATED',
      title: `คำขอความช่วยเหลือใหม่ ${incident.priority}`,
      body: `${incident.category} · ผู้ได้รับผลกระทบ ${incident.affectedCount} คน${
        hasVulnerable ? ' · มีกลุ่มเปราะบาง' : ''
      }`,
    }));

    // The requester only ever gets an acknowledgement — never a promise.
    if (incident.requesterUserId) {
      inboxes.push({
        target: { kind: 'USER', id: incident.requesterUserId },
        type: 'DISASTER_INCIDENT_ACKNOWLEDGED',
        title: 'ได้รับคำขอความช่วยเหลือแล้ว',
        body: 'เจ้าหน้าที่ได้รับเรื่องและกำลังตรวจสอบ กรุณาเตรียมพร้อมติดต่อกลับ',
      });
    }

    await this.fanOut({
      rooms: this.adminAndOrg(incident.organizationId),
      event: 'DISASTER_INCIDENT_CREATED',
      payload,
      inboxes,
    });

    // Citizen room is the requester's own room — never the incident id, which
    // no socket ever joins.
    if (incident.requesterUserId) {
      this.gateway.emit(`disaster:user:${incident.requesterUserId}`, 'DISASTER_INCIDENT_ACKNOWLEDGED', {
        incidentId: incident.id,
        incidentState: incident.incidentState,
        message: 'request_received',
      });
    }
  }

  async incidentUpdated(incident: IncidentView): Promise<void> {
    const payload = {
      incidentId: incident.id,
      incidentState: incident.incidentState,
      priority: incident.priority,
    };
    const body = this.stateLabel(incident.incidentState);

    const inboxes = this.targets(incident.organizationId).map((target) => ({
      target,
      type: 'DISASTER_INCIDENT_UPDATED',
      title: `อัปเดตเหตุ ${incident.category}`,
      body,
    }));

    if (incident.requesterUserId) {
      inboxes.push({
        target: { kind: 'USER', id: incident.requesterUserId },
        type: 'DISASTER_INCIDENT_UPDATED',
        title: 'ความคืบหน้าคำขอความช่วยเหลือ',
        body,
      });
      this.gateway.emit(`disaster:user:${incident.requesterUserId}`, 'DISASTER_INCIDENT_UPDATED', {
        ...payload,
        message: body,
        occurredAt: new Date().toISOString(),
      });
    }

    await this.fanOut({
      rooms: this.adminAndOrg(incident.organizationId),
      event: 'DISASTER_INCIDENT_UPDATED',
      payload,
      inboxes,
    });
  }

  /* --------------------------------------------------------------- offers */

  async offerNew(providerId: string, payload: Record<string, unknown>): Promise<void> {
    await this.fanOut({
      rooms: [`disaster:provider:${providerId}`],
      event: 'DISASTER_OFFER_NEW',
      payload,
      inboxes: [
        {
          target: { kind: 'PROVIDER', id: providerId },
          type: 'DISASTER_OFFER_NEW',
          title: 'มีงานช่วยเหลือใหม่',
          body: 'เปิดแอปเพื่อดูรายละเอียดและตอบรับภายในเวลาที่กำหนด',
        },
      ],
    });
  }

  async offerExpired(providerId: string, assignmentId: string): Promise<void> {
    await this.fanOut({
      rooms: [`disaster:provider:${providerId}`],
      event: 'DISASTER_OFFER_EXPIRED',
      payload: { assignmentId },
      inboxes: [
        {
          target: { kind: 'PROVIDER', id: providerId },
          type: 'DISASTER_OFFER_EXPIRED',
          title: 'งานช่วยเหลือหมดเวลาตอบรับ',
          body: 'ทีมไม่ได้รับงานนี้แล้ว ระบบจะเสนอเหตุอื่นให้ตามลำดับ',
        },
      ],
    });
  }

  async offerAccepted(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    await this.fanOut({
      rooms: this.adminAndOrg(orgId),
      event: 'DISASTER_OFFER_ACCEPTED',
      payload,
      inboxes: this.targets(orgId).map((target) => ({
        target,
        type: 'DISASTER_OFFER_ACCEPTED',
        title: 'ทีมตอบรับงานช่วยเหลือ',
        body: 'ทีมรับงานแล้ว ระบบจะแจ้งผู้ขอความช่วยเหลือว่ามีทีมออกเดินทาง',
      })),
    });
  }

  async offerDeclined(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    await this.fanOut({
      rooms: this.adminAndOrg(orgId),
      event: 'DISASTER_OFFER_DECLINED',
      payload,
      inboxes: this.targets(orgId).map((target) => ({
        target,
        type: 'DISASTER_OFFER_DECLINED',
        title: 'ทีมปฏิเสธงานช่วยเหลือ',
        body: 'ต้องมอบหมายทีมใหม่จากรายการที่ระบบจัดอันดับไว้',
      })),
    });
  }

  async teamAvailability(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    await this.fanOut({
      rooms: this.adminAndOrg(orgId),
      event: 'DISASTER_TEAM_AVAILABILITY',
      payload,
      inboxes: this.targets(orgId).map((target) => ({
        target,
        type: 'DISASTER_TEAM_AVAILABILITY',
        title: 'สถานะทีมเปลี่ยนแปลง',
        body: String(payload.message ?? 'ทีมปรับสถานะความพร้อม'),
      })),
    });
  }

  /** Emitted when the safety gate cannot confirm a route or area is safe. */
  async safetyUnconfirmed(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    await this.fanOut({
      rooms: this.adminAndOrg(orgId),
      event: 'DISASTER_SAFETY_UNCONFIRMED',
      payload,
      inboxes: this.targets(orgId).map((target) => ({
        target,
        type: 'DISASTER_SAFETY_UNCONFIRMED',
        title: 'ยังไม่ยืนยันความปลอดภัย',
        body: 'ระบบไม่ยืนยันเส้นทาง/พื้นที่ปลอดภัย ต้องมีเจ้าหน้าที่ตัดสินใจและบันทึกเหตุผล',
      })),
    });
  }

  /* --------------------------------------------------------------- alerts */

  async alertPublished(alert: {
    id: string;
    category: string;
    title: string;
    confidence: string;
  }): Promise<void> {
    // UNVERIFIED field notes are not pushed: they must not look like an alarm.
    if (alert.confidence === 'UNVERIFIED') return;
    await this.fanOut({
      rooms: ['disaster:admin'],
      event: 'DISASTER_ALERT_PUBLISHED',
      payload: {
        alertId: alert.id,
        category: alert.category,
        title: alert.title,
        confidence: alert.confidence,
      },
      inboxes: [
        {
          target: { kind: 'ADMIN' },
          type: 'DISASTER_ALERT_PUBLISHED',
          title: `เผยแพร่ประกาศภัย: ${alert.title}`,
          body: `${alert.category} · ระดับความน่าเชื่อถือ ${alert.confidence}`,
        },
      ],
    });
  }

  async alertRetracted(alert: { id: string }): Promise<void> {
    await this.fanOut({
      rooms: ['disaster:admin'],
      event: 'DISASTER_ALERT_RETRACTED',
      payload: { alertId: alert.id },
      inboxes: [
        {
          target: { kind: 'ADMIN' },
          type: 'DISASTER_ALERT_RETRACTED',
          title: 'ยกเลิกประกาศภัย',
          body: 'ประกาศถูกยกเลิกและไม่แสดงต่อสาธารณะแล้ว',
        },
      ],
    });
  }
}
