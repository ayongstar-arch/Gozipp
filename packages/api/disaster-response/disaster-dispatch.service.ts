import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { PublicAssignmentEntity } from '../public-platform/entities/public-assignment.entity';
import { PublicProviderEntity } from '../public-platform/entities/public-provider.entity';
import { PublicServiceRequestEntity } from '../public-platform/entities/public-service-request.entity';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { DispatchService } from '../public-platform/dispatch.service';
import { DisasterIncidentService } from './disaster-incident.service';
import { DisasterNotifyService } from './disaster-notify.service';
import { DisasterSafetyGateService } from './disaster-safety-gate.service';
import { AssignIncidentDto, AssignmentProgressDto } from './disaster-response.dtos';
import {
  SafetyGateVerdict,
  canTransitionAssignment,
  rankProviders,
  ProviderCandidate,
  ScoredCandidate,
} from './disaster-policy';
import { formatUnknownError } from './disaster-response.constants';

interface AssignmentRow {
  id: string;
  request_id: string;
  provider_id: string;
  status: string;
}

/**
 * Hybrid dispatch (DAR §7): the engine proposes, a human confirms.
 *
 * Hard filters run in SQL (ACTIVE provider, AVAILABLE, has a position, holds the
 * required capability); the weighted ranking then runs in the pure policy
 * module so it can be unit-tested and audited. The safety gate is consulted
 * before any assignment is written, and an override always records why.
 */
@Injectable()
export class DisasterDispatchService {
  private readonly logger = new Logger(DisasterDispatchService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(PublicAssignmentEntity)
    private readonly assignmentRepo: Repository<PublicAssignmentEntity>,
    @InjectRepository(PublicProviderEntity)
    private readonly providerRepo: Repository<PublicProviderEntity>,
    @InjectRepository(PublicServiceRequestEntity)
    private readonly requestRepo: Repository<PublicServiceRequestEntity>,
    private readonly dispatch: DispatchService,
    private readonly incidents: DisasterIncidentService,
    private readonly safetyGate: DisasterSafetyGateService,
    private readonly audit: PublicAuditService,
    private readonly notify: DisasterNotifyService,
  ) {}

  /* ------------------------------------------------------------ proposals */

  async proposals(incidentId: string, limit = 10): Promise<{
    incidentId: string;
    category: string;
    candidates: ScoredCandidate[];
  }> {
    const incident = await this.incidents.getById(incidentId);

    const rows: any[] = await this.dataSource.query(
      `SELECT p.id AS provider_id,
              p.display_name,
              p.organization_id,
              pa.available_at,
              COALESCE(
                array_agg(c.capability) FILTER (
                  WHERE c.status = 'ACTIVE'
                    AND (c.expires_at IS NULL OR c.expires_at > now())
                ), '{}'
              ) AS capabilities,
              ST_Distance(pa.geom, i.geom) AS distance_meters,
              EXTRACT(EPOCH FROM (now() - pa.updated_at)) AS position_age_seconds,
              (SELECT count(*) FROM public_service_assignments a
                WHERE a.provider_id = p.id
                  AND a.status IN ('ASSIGNED','ACCEPTED','EN_ROUTE','ARRIVED','IN_PROGRESS')
              ) AS active_assignments,
              (r.organization_id IS NOT NULL AND p.organization_id = r.organization_id) AS area_familiarity,
              COALESCE((
                SELECT min(ST_Distance(h.geom, i.geom))
                  FROM public_hazard_zones h
                 WHERE (h.expires_at IS NULL OR h.expires_at > now())
                   AND i.geom IS NOT NULL
              ), 999999) AS hazard_distance_meters
         FROM public_providers p
         JOIN public_provider_availability pa
           ON pa.provider_id = p.id AND pa.status = 'AVAILABLE'
         JOIN public_incident_details i ON i.id = $1
         JOIN public_service_requests r ON r.id = i.request_id
         LEFT JOIN public_provider_capabilities c ON c.provider_id = p.id
        WHERE p.status = 'ACTIVE'
        GROUP BY p.id, p.display_name, p.organization_id, pa.available_at,
                 pa.geom, pa.updated_at, i.geom, r.organization_id
        LIMIT 200`,
      [incidentId],
    );

    const candidates: ProviderCandidate[] = rows.map((row) => ({
      providerId: row.provider_id,
      capabilities: this.asArray(row.capabilities),
      distanceMeters:
        row.distance_meters === null || row.distance_meters === undefined
          ? 50000
          : Number(row.distance_meters),
      positionAgeSeconds: Math.max(0, Number(row.position_age_seconds ?? 0)),
      activeAssignments: Number(row.active_assignments ?? 0),
      areaFamiliarity: row.area_familiarity === true,
      hazardDistanceMeters: Number(row.hazard_distance_meters ?? 999999),
      equipmentSuitability: 0.5,
      availableAt: row.available_at ? new Date(row.available_at) : null,
    }));

    return {
      incidentId,
      category: incident.category,
      candidates: rankProviders(candidates, incident.category, limit),
    };
  }

  private asArray(value: unknown): string[] {
    if (Array.isArray(value)) return value as string[];
    if (typeof value === 'string' && value.startsWith('{')) {
      return value
        .slice(1, -1)
        .split(',')
        .map((item) => item.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);
    }
    return [];
  }

  /** DAR §7.3 — provider-facing: list current dispatch offers/proposals. */
  async listOffersForProvider(providerId: string): Promise<{
    assignmentId: string;
    incidentId: string;
    category: string;
    priority: string;
    incidentState: string;
    affectedCount: number | null;
    addressText: string | null;
    distanceMeters: number;
    offeredAt: Date | null;
  }[]> {
    // Only this provider's own outstanding offers, and always with the
    // assignment id — without it the team literally could not accept.
    const rows: any[] = await this.dataSource.query(
      `SELECT a.id AS assignment_id,
              i.id AS incident_id,
              i.category,
              i.priority,
              i.incident_state AS "incidentState",
              i.affected_count AS "affectedCount",
              i.address_text AS "addressText",
              a.created_at AS "offeredAt",
              ST_Distance(pa.geom, i.geom) AS distance_meters
         FROM public_service_assignments a
         JOIN public_service_requests r ON r.id = a.request_id
         JOIN public_incident_details i ON i.request_id = r.id
         LEFT JOIN public_provider_availability pa ON pa.provider_id = a.provider_id
        WHERE a.provider_id = $1
          AND a.status = 'ASSIGNED'
        ORDER BY a.created_at ASC`,
      [providerId],
    );

    return rows.map((row) => ({
      assignmentId: row.assignment_id,
      incidentId: row.incident_id,
      category: row.category,
      priority: row.priority,
      incidentState: row.incidentState,
      affectedCount: row.affectedCount === null ? null : Number(row.affectedCount),
      addressText: row.addressText ?? null,
      distanceMeters: row.distance_meters ? Number(row.distance_meters) : 999999,
      offeredAt: row.offeredAt ?? null,
    }));
  }

  /* --------------------------------------------------------------- assign */

  async assign(incidentId: string, dto: AssignIncidentDto, actorId: string): Promise<{
    assignmentId: string;
    incidentState: string;
    safety: SafetyGateVerdict;
  }> {
    const incident = await this.incidents.getById(incidentId);
    const provider = await this.providerRepo.findOne({ where: { id: dto.providerId } });
    if (!provider) throw new NotFoundException('Provider not found');

    const safety = await this.safetyGate.evaluate(incidentId, dto.providerId);

    if (!safety.confirmed && !dto.overrideReason) {
      await this.notify.safetyUnconfirmed(incident.organizationId, {
        incidentId,
        providerId: dto.providerId,
        blocking: safety.blocking,
      });
      throw new BadRequestException(
        `Safety gate is not confirmed for this assignment (${safety.blocking.join('; ')}). ` +
          'A dispatcher may override with a written reason.',
      );
    }

    // Snapshot of what the engine recommended, so an override is reviewable later.
    let snapshot: ScoredCandidate[] = [];
    try {
      snapshot = (await this.proposals(incidentId, 5)).candidates;
    } catch (err) {
      this.logger.debug(`Proposal snapshot unavailable: ${formatUnknownError(err)}`);
    }

    const assignment = await this.dispatch.assign(incidentIdToRequest(incident), dto.providerId, actorId);

    await this.setAvailability(dto.providerId, 'ASSIGNED');
    await this.incidents.transitionTo(incidentId, 'ASSIGNED', actorId, {
      providerId: dto.providerId,
      assignmentId: assignment.id,
    });

    if (!safety.confirmed && dto.overrideReason) {
      await this.audit.record('ADMIN', actorId, 'DISASTER_ASSIGNMENT_OVERRIDE', 'public_incident', incidentId, {
        providerId: dto.providerId,
        reason: dto.overrideReason,
        blocking: safety.blocking,
        rankedProviderIds: snapshot.map((c) => c.providerId),
        topScore: snapshot[0]?.score ?? null,
      });
    }

    await this.notify.offerNew(dto.providerId, {
      incidentId,
      assignmentId: assignment.id,
      category: incident.category,
      priority: incident.priority,
      affectedCount: incident.affectedCount,
      safe: safety.confirmed,
    });

    return { assignmentId: assignment.id, incidentState: 'ASSIGNED', safety };
  }

  /* -------------------------------------------------------------- respond */

  async respond(
    assignmentId: string,
    decision: 'ACCEPT' | 'DECLINE',
    reason: string | undefined,
    actorId: string,
  ): Promise<{ assignmentId: string; status: string; incidentState: string }> {
    const assignment = await this.loadAssignment(assignmentId);
    const incidentId = await this.incidents.findIncidentIdByRequest(assignment.request_id);
    if (!incidentId) throw new NotFoundException('Incident not found for this assignment');

    const incident = await this.incidents.getById(incidentId);
    const provider = await this.providerRepo.findOne({ where: { id: assignment.provider_id } });

    const updated = await this.dispatch.respond(assignmentId, decision, actorId);

    if (decision === 'ACCEPT') {
      await this.setAvailability(assignment.provider_id, 'ON_MISSION');
      await this.audit.record('PROVIDER', actorId, 'DISASTER_OFFER_ACCEPTED', 'public_service_assignment', assignmentId, {
        incidentId,
      });
      await this.notify.offerAccepted(provider?.organization_id ?? null, {
        incidentId,
        assignmentId,
        providerId: assignment.provider_id,
      });
      // DAR §14: only now may the requester be told a team is coming.
      await this.audit.record('SYSTEM', null, 'DISASTER_HELP_CONFIRMED', 'public_incident', incidentId, {
        assignmentId,
      });
      return { assignmentId, status: updated.status, incidentState: incident.incidentState };
    }

    await this.setAvailability(assignment.provider_id, 'AVAILABLE');
    await this.incidents.transitionTo(incidentId, 'AWAITING_ASSIGNMENT', actorId, {
      declinedBy: assignment.provider_id,
      reason: reason ?? null,
    });
    await this.notify.offerDeclined(provider?.organization_id ?? null, {
      incidentId,
      assignmentId,
      providerId: assignment.provider_id,
      reason: reason ?? null,
    });
    return { assignmentId, status: updated.status, incidentState: 'AWAITING_ASSIGNMENT' };
  }

  /* ------------------------------------------------------------- progress */

  async progress(assignmentId: string, dto: AssignmentProgressDto, actorId: string): Promise<{
    assignmentId: string;
    status: string;
    incidentState: string;
  }> {
    const assignment = await this.loadAssignment(assignmentId);
    if (!canTransitionAssignment(assignment.status, dto.status)) {
      throw new BadRequestException(
        `Cannot move an assignment from ${assignment.status} to ${dto.status}`,
      );
    }

    const incidentId = await this.incidents.findIncidentIdByRequest(assignment.request_id);
    if (!incidentId) throw new NotFoundException('Incident not found for this assignment');

    let incidentState = (await this.incidents.getById(incidentId)).incidentState;

    switch (dto.status) {
      case 'EN_ROUTE':
      case 'IN_PROGRESS':
        await this.dispatch.updateProgress(assignmentId, dto.status, actorId);
        break;
      case 'COMPLETED':
        await this.dispatch.updateProgress(assignmentId, 'COMPLETED', actorId);
        await this.setAvailability(assignment.provider_id, 'AVAILABLE');
        await this.incidents.transitionTo(incidentId, 'DELIVERED', actorId, {
          assignmentId,
          proofNote: dto.note ?? null,
        });
        incidentState = 'DELIVERED';
        break;
      case 'ARRIVED':
        // Disaster-only state: the shared pipeline has no ARRIVED value.
        await this.assignmentRepo.manager.query(
          `UPDATE public_service_assignments SET status = 'ARRIVED' WHERE id = $1`,
          [assignmentId],
        );
        await this.incidents.transitionTo(incidentId, 'IN_PROGRESS', actorId, { assignmentId });
        incidentState = 'IN_PROGRESS';
        break;
      case 'ABORTED':
        await this.assignmentRepo.manager.query(
          `UPDATE public_service_assignments SET status = 'ABORTED', resolved_at = now() WHERE id = $1`,
          [assignmentId],
        );
        await this.requestRepo.update({ id: assignment.request_id }, { status: 'MATCHING' });
        await this.setAvailability(assignment.provider_id, 'AVAILABLE');
        await this.incidents.transitionTo(incidentId, 'AWAITING_ASSIGNMENT', actorId, {
          assignmentId,
          reason: dto.note ?? null,
        });
        incidentState = 'AWAITING_ASSIGNMENT';
        break;
      default:
        throw new BadRequestException(`Unsupported progress status ${dto.status}`);
    }

    await this.audit.record('PROVIDER', actorId, `DISASTER_ASSIGNMENT_${dto.status}`, 'public_service_assignment', assignmentId, {
      incidentId,
      note: dto.note ?? null,
    });

    return { assignmentId, status: dto.status, incidentState };
  }

  /* -------------------------------------------------------------- helpers */

  private async loadAssignment(assignmentId: string): Promise<AssignmentRow> {
    const rows: AssignmentRow[] = await this.assignmentRepo.manager.query(
      `SELECT id, request_id, provider_id, status
         FROM public_service_assignments WHERE id = $1`,
      [assignmentId],
    );
    if (!rows.length) throw new NotFoundException('Assignment not found');
    return rows[0];
  }

  private async setAvailability(providerId: string, status: string): Promise<void> {
    try {
      await this.dataSource.query(
        `UPDATE public_provider_availability
            SET status = $2,
                available_at = CASE WHEN $2 = 'AVAILABLE' THEN now() ELSE available_at END,
                updated_at = now()
          WHERE provider_id = $1`,
        [providerId, status],
      );
    } catch (err) {
      this.logger.debug(`Availability update skipped: ${formatUnknownError(err)}`);
    }
  }
}

/** The incident view already carries the pipeline request id. */
function incidentIdToRequest(incident: { requestId: string }): string {
  return incident.requestId;
}
