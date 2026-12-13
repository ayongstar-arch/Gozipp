import { Injectable } from '@nestjs/common';
import { DisasterResponseGateway } from './disaster-response.gateway';
import { IncidentView } from './disaster-incident.service';

/**
 * Realtime + in-app notification fan-out for the disaster context (DAR §12).
 *
 * Scope note (G3): PushService only exposes the MOTO-specific
 * `notifyJobOffer(...)`, and SmsService only exposes `sendOtp(...)`. Reusing
 * either for disaster messaging would mean changing a commercial service, so
 * R1 delivers in-app/socket notifications only. Web Push and SMS for disaster
 * events need a generic `notify()` added to those services, which is a separate
 * approved change — it is not smuggled into this module.
 */
@Injectable()
export class DisasterNotifyService {
  constructor(private readonly gateway: DisasterResponseGateway) {}

  private adminAndOrg(orgId: string | null | undefined): string[] {
    const rooms = ['disaster:admin'];
    if (orgId) rooms.push(`disaster:org:${orgId}`);
    return rooms;
  }

  /** DAR §14: nothing may claim "help is coming" before a team has accepted. */
  async incidentCreated(incident: IncidentView): Promise<void> {
    this.gateway.emitMany(this.adminAndOrg(incident.organizationId), 'DISASTER_INCIDENT_CREATED', {
      incidentId: incident.id,
      category: incident.category,
      priority: incident.priority,
      incidentState: incident.incidentState,
      affectedCount: incident.affectedCount,
      hasVulnerable:
        incident.vulnerable.elderly +
          incident.vulnerable.children +
          incident.vulnerable.disabled +
          incident.vulnerable.medical >
        0,
      occurredAt: new Date().toISOString(),
    });
    this.gateway.emit(`disaster:user:${incident.id}`, 'DISASTER_INCIDENT_ACKNOWLEDGED', {
      incidentId: incident.id,
      incidentState: incident.incidentState,
      message: 'request_received',
    });
  }

  async incidentUpdated(incident: IncidentView): Promise<void> {
    this.gateway.emitMany(this.adminAndOrg(incident.organizationId), 'DISASTER_INCIDENT_UPDATED', {
      incidentId: incident.id,
      incidentState: incident.incidentState,
      priority: incident.priority,
      occurredAt: new Date().toISOString(),
    });
  }

  async offerNew(providerId: string, payload: Record<string, unknown>): Promise<void> {
    this.gateway.emit(`disaster:provider:${providerId}`, 'DISASTER_OFFER_NEW', {
      ...payload,
      occurredAt: new Date().toISOString(),
    });
  }

  async offerExpired(providerId: string, assignmentId: string): Promise<void> {
    this.gateway.emit(`disaster:provider:${providerId}`, 'DISASTER_OFFER_EXPIRED', {
      assignmentId,
      occurredAt: new Date().toISOString(),
    });
  }

  async offerAccepted(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    this.gateway.emitMany(this.adminAndOrg(orgId), 'DISASTER_OFFER_ACCEPTED', {
      ...payload,
      occurredAt: new Date().toISOString(),
    });
  }

  async offerDeclined(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    this.gateway.emitMany(this.adminAndOrg(orgId), 'DISASTER_OFFER_DECLINED', {
      ...payload,
      occurredAt: new Date().toISOString(),
    });
  }

  async teamAvailability(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    this.gateway.emitMany(this.adminAndOrg(orgId), 'DISASTER_TEAM_AVAILABILITY', {
      ...payload,
      occurredAt: new Date().toISOString(),
    });
  }

  /** Emitted when the safety gate cannot confirm a route or area is safe. */
  async safetyUnconfirmed(orgId: string | null, payload: Record<string, unknown>): Promise<void> {
    this.gateway.emitMany(this.adminAndOrg(orgId), 'DISASTER_SAFETY_UNCONFIRMED', {
      ...payload,
      occurredAt: new Date().toISOString(),
    });
  }

  async alertPublished(alert: { id: string; category: string; title: string; confidence: string }): Promise<void> {
    // UNVERIFIED field notes are not pushed: they must not look like an alarm.
    if (alert.confidence === 'UNVERIFIED') return;
    this.gateway.emit('disaster:admin', 'DISASTER_ALERT_PUBLISHED', {
      alertId: alert.id,
      category: alert.category,
      title: alert.title,
      confidence: alert.confidence,
      occurredAt: new Date().toISOString(),
    });
  }

  async alertRetracted(alert: { id: string }): Promise<void> {
    this.gateway.emit('disaster:admin', 'DISASTER_ALERT_RETRACTED', {
      alertId: alert.id,
      occurredAt: new Date().toISOString(),
    });
  }
}
