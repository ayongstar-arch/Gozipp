import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicAssignmentEntity } from '../public-platform/entities/public-assignment.entity';
import { PublicServiceRequestEntity } from '../public-platform/entities/public-service-request.entity';
import { PublicProviderEntity } from '../public-platform/entities/public-provider.entity';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { DispatchService } from '../public-platform/dispatch.service';
import { PublicIncidentDetailsEntity } from './entities/public-incident-details.entity';
import { PublicProviderCapabilityEntity } from './entities/public-provider-capability.entity';
import { PublicProviderAvailabilityEntity } from './entities/public-provider-availability.entity';
import {
  DISASTER_DOMAIN,
  INCIDENT_STATES,
  PIPELINE_STATUS_FOR,
  PRIORITY_URGENCY,
  Priority,
  TERMS_REQUIRED_MESSAGE,
  formatUnknownError,
  isIncidentCategory,
} from './disaster-response.constants';
import {
  canTransitionIncident,
  derivePriority,
  haversineMeters,
  isDuplicateSubmission,
  normalizePhone,
} from './disaster-policy';
import {
  CloseIncidentDto,
  CreateIncidentDto,
  ReferIncidentDto,
  VerifyIncidentDto,
} from './disaster-response.dtos';
import { DisasterNotifyService } from './disaster-notify.service';

export interface IncidentView {
  id: string;
  requestId: string;
  category: string;
  incidentState: string;
  priority: string;
  affectedCount: number;
  vulnerable: {
    elderly: number;
    children: number;
    disabled: number;
    medical: number;
  };
  reporterIsVictim: boolean;
  reporterName: string | null;
  needDescription: string | null;
  addressText: string | null;
  floodDepthCm: number | null;
  lat: number | null;
  lng: number | null;
  requesterPhone: string | null;
  requesterUserId: string | null;
  organizationId: string | null;
  verifiedAt: Date | null;
  referredTo: string | null;
  createdAt: Date;
  updatedAt: Date;
  duplicate?: boolean;
}

interface IncidentRow {
  id: string;
  request_id: string;
  category: string;
  incident_state: string;
  priority: string;
  affected_count: number;
  vulnerable_elderly: number;
  vulnerable_children: number;
  vulnerable_disabled: number;
  vulnerable_medical: number;
  reporter_is_victim: boolean;
  reporter_name: string | null;
  requester_user_id: string | null;
  flood_depth_cm: number | null;
  address_text: string | null;
  verified_at: Date | null;
  referred_to: string | null;
  created_at: Date;
  updated_at: Date;
  requester_phone: string | null;
  need_description: string | null;
  organization_id: string | null;
  lat: number | null;
  lng: number | null;
}

/**
 * Incident creation and lifecycle (DAR §5, §8).
 *
 * Writes go to public_service_requests (shared pipeline) plus
 * public_incident_details (disaster lifecycle). The shared DispatchService owns
 * assignment rows, so there is exactly one writer per concern.
 */
@Injectable()
export class DisasterIncidentService {
  private readonly logger = new Logger(DisasterIncidentService.name);

  constructor(
    @InjectRepository(PublicIncidentDetailsEntity)
    private readonly detailsRepo: Repository<PublicIncidentDetailsEntity>,
    @InjectRepository(PublicServiceRequestEntity)
    private readonly requestRepo: Repository<PublicServiceRequestEntity>,
    @InjectRepository(PublicAssignmentEntity)
    private readonly assignmentRepo: Repository<PublicAssignmentEntity>,
    @InjectRepository(PublicProviderEntity)
    private readonly providerRepo: Repository<PublicProviderEntity>,
    @InjectRepository(PublicProviderCapabilityEntity)
    private readonly capabilityRepo: Repository<PublicProviderCapabilityEntity>,
    @InjectRepository(PublicProviderAvailabilityEntity)
    private readonly availabilityRepo: Repository<PublicProviderAvailabilityEntity>,
    private readonly dispatch: DispatchService,
    private readonly audit: PublicAuditService,
    private readonly notify: DisasterNotifyService,
  ) {}

  /* -------------------------------------------------------------- create */

  async create(userId: string, dto: CreateIncidentDto): Promise<IncidentView> {
    if (dto.termsAccepted !== true) {
      throw new BadRequestException(TERMS_REQUIRED_MESSAGE);
    }
    if (!isIncidentCategory(dto.category)) {
      throw new BadRequestException(`Unknown incident category ${dto.category}`);
    }

    // 1. Idempotent retry: the client generates one key per submission.
    if (dto.clientRequestId) {
      const existing = await this.detailsRepo.findOne({
        where: { client_request_id: dto.clientRequestId },
      });
      if (existing) {
        const view = await this.getById(existing.id);
        return { ...view, duplicate: true };
      }
    }

    // 2. Same phone, same place, within the window = the same emergency.
    const duplicate = await this.findRecentDuplicate(dto);
    if (duplicate) {
      return { ...(await this.getById(duplicate)), duplicate: true };
    }

    const priority: Priority = (dto.priority as Priority) ?? derivePriority(dto);

    const request = await this.requestRepo.save(
      this.requestRepo.create({
        domain: DISASTER_DOMAIN,
        service_type_id: null,
        organization_id: null,
        requester_phone: normalizePhone(dto.requesterPhone),
        pickup_lat: dto.lat ?? null,
        pickup_lng: dto.lng ?? null,
        need_description: dto.needDescription ?? null,
        scheduled_for: null,
        urgency: PRIORITY_URGENCY[priority],
        status: 'REQUESTED',
      }),
    );

    const details = await this.detailsRepo.save(
      this.detailsRepo.create({
        request_id: request.id,
        category: dto.category,
        incident_state: 'SUBMITTED',
        priority,
        affected_count: dto.affectedCount ?? 1,
        vulnerable_elderly: dto.vulnerableElderly ?? 0,
        vulnerable_children: dto.vulnerableChildren ?? 0,
        vulnerable_disabled: dto.vulnerableDisabled ?? 0,
        vulnerable_medical: dto.vulnerableMedical ?? 0,
        reporter_is_victim: dto.reporterIsVictim ?? true,
        reporter_name: dto.reporterName ?? null,
        requester_user_id: userId ?? null,
        flood_depth_cm: dto.floodDepthCm ?? null,
        address_text: dto.addressText ?? null,
        client_request_id: dto.clientRequestId ?? null,
        terms_accepted_at: new Date(),
      }),
    );

    if (dto.lat != null && dto.lng != null) {
      await this.setPoint(details.id, dto.lat, dto.lng);
    }

    await this.audit.record('SYSTEM', userId ?? null, 'DISASTER_INCIDENT_CREATED', 'public_incident', details.id, {
      category: dto.category,
      priority,
      affectedCount: dto.affectedCount ?? 1,
    });

    const view = await this.getById(details.id);
    await this.notify.incidentCreated(view);
    return view;
  }

  private async findRecentDuplicate(dto: CreateIncidentDto): Promise<string | null> {
    const rows: IncidentRow[] = await this.detailsRepo.manager.query(
      `SELECT i.id, i.request_id, i.category, i.incident_state, i.priority,
              i.affected_count, i.vulnerable_elderly, i.vulnerable_children,
              i.vulnerable_disabled, i.vulnerable_medical, i.reporter_is_victim,
              i.reporter_name, i.requester_user_id, i.flood_depth_cm, i.address_text,
              i.verified_at, i.referred_to, i.created_at, i.updated_at,
              r.requester_phone, r.need_description, r.organization_id,
              r.pickup_lat AS lat, r.pickup_lng AS lng
         FROM public_incident_details i
         JOIN public_service_requests r ON r.id = i.request_id
        WHERE r.requester_phone = $1
          AND i.incident_state NOT IN ('CANCELLED','UNABLE_TO_COMPLETE','RESOLVED','REFERRED')
          AND i.created_at > now() - interval '1 day'
        ORDER BY i.created_at DESC
        LIMIT 5`,
      [normalizePhone(dto.requesterPhone)],
    );

    const now = new Date();
    for (const row of rows) {
      const duplicate = isDuplicateSubmission(
        {
          phone: row.requester_phone ?? '',
          lat: row.lat,
          lng: row.lng,
          createdAt: new Date(row.created_at),
        },
        {
          phone: dto.requesterPhone,
          lat: dto.lat ?? null,
          lng: dto.lng ?? null,
          createdAt: now,
        },
      );
      if (duplicate) return row.id;
    }
    return null;
  }

  private async setPoint(incidentId: string, lat: number, lng: number): Promise<void> {
    await this.detailsRepo.manager.query(
      `UPDATE public_incident_details
          SET geom = ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography,
              updated_at = now()
        WHERE id = $1`,
      [incidentId, lat, lng],
    );
  }

  /* ---------------------------------------------------------------- reads */

  async getById(incidentId: string): Promise<IncidentView> {
    const rows: IncidentRow[] = await this.detailsRepo.manager.query(
      `SELECT i.id, i.request_id, i.category, i.incident_state, i.priority,
              i.affected_count, i.vulnerable_elderly, i.vulnerable_children,
              i.vulnerable_disabled, i.vulnerable_medical, i.reporter_is_victim,
              i.reporter_name, i.requester_user_id, i.flood_depth_cm, i.address_text,
              i.verified_at, i.referred_to, i.created_at, i.updated_at,
              r.requester_phone, r.need_description, r.organization_id,
              r.pickup_lat AS lat, r.pickup_lng AS lng
         FROM public_incident_details i
         JOIN public_service_requests r ON r.id = i.request_id
        WHERE i.id = $1`,
      [incidentId],
    );
    if (!rows.length) {
      throw new NotFoundException('Incident not found');
    }
    return this.toView(rows[0]);
  }

  async listForCitizen(userId: string): Promise<IncidentView[]> {
    const rows: IncidentRow[] = await this.detailsRepo.manager.query(
      `SELECT i.id, i.request_id, i.category, i.incident_state, i.priority,
              i.affected_count, i.vulnerable_elderly, i.vulnerable_children,
              i.vulnerable_disabled, i.vulnerable_medical, i.reporter_is_victim,
              i.reporter_name, i.requester_user_id, i.flood_depth_cm, i.address_text,
              i.verified_at, i.referred_to, i.created_at, i.updated_at,
              r.requester_phone, r.need_description, r.organization_id,
              r.pickup_lat AS lat, r.pickup_lng AS lng
         FROM public_incident_details i
         JOIN public_service_requests r ON r.id = i.request_id
        WHERE i.requester_user_id = $1
        ORDER BY i.created_at DESC
        LIMIT 50`,
      [userId],
    );
    return rows.map((row) => this.toView(row));
  }

  async list(filters: {
    organizationId?: string | null;
    category?: string;
    priority?: string;
    state?: string;
  }): Promise<IncidentView[]> {
    const params: any[] = [];
    const where: string[] = [];

    if (filters.organizationId) {
      params.push(filters.organizationId);
      where.push(`r.organization_id = $${params.length}`);
    }
    if (filters.category) {
      params.push(filters.category);
      where.push(`i.category = $${params.length}`);
    }
    if (filters.priority) {
      params.push(filters.priority);
      where.push(`i.priority = $${params.length}`);
    }
    if (filters.state) {
      params.push(filters.state);
      where.push(`i.incident_state = $${params.length}`);
    }

    const rows: IncidentRow[] = await this.detailsRepo.manager.query(
      `SELECT i.id, i.request_id, i.category, i.incident_state, i.priority,
              i.affected_count, i.vulnerable_elderly, i.vulnerable_children,
              i.vulnerable_disabled, i.vulnerable_medical, i.reporter_is_victim,
              i.reporter_name, i.requester_user_id, i.flood_depth_cm, i.address_text,
              i.verified_at, i.referred_to, i.created_at, i.updated_at,
              r.requester_phone, r.need_description, r.organization_id,
              r.pickup_lat AS lat, r.pickup_lng AS lng
         FROM public_incident_details i
         JOIN public_service_requests r ON r.id = i.request_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY
          CASE i.priority WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 WHEN 'P3' THEN 3 ELSE 4 END,
          i.created_at ASC
        LIMIT 200`,
      params,
    );
    return rows.map((row) => this.toView(row));
  }

  private toView(row: IncidentRow): IncidentView {
    return {
      id: row.id,
      requestId: row.request_id,
      category: row.category,
      incidentState: row.incident_state,
      priority: row.priority,
      affectedCount: row.affected_count,
      vulnerable: {
        elderly: row.vulnerable_elderly,
        children: row.vulnerable_children,
        disabled: row.vulnerable_disabled,
        medical: row.vulnerable_medical,
      },
      reporterIsVictim: row.reporter_is_victim,
      reporterName: row.reporter_name,
      needDescription: row.need_description,
      addressText: row.address_text,
      floodDepthCm: row.flood_depth_cm,
      lat: row.lat,
      lng: row.lng,
      requesterPhone: row.requester_phone,
      requesterUserId: row.requester_user_id,
      organizationId: row.organization_id,
      verifiedAt: row.verified_at,
      referredTo: row.referred_to,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /* ----------------------------------------------------------- lifecycle */

  async verify(incidentId: string, dto: VerifyIncidentDto, actorId: string): Promise<IncidentView> {
    const current = await this.getById(incidentId);
    if (!['SUBMITTED', 'RECEIVED', 'UNDER_VERIFICATION'].includes(current.incidentState)) {
      throw new BadRequestException(`Cannot verify an incident in state ${current.incidentState}`);
    }

    const next = derivePriority({
      category: current.category,
      affectedCount: current.affectedCount,
      vulnerableElderly: current.vulnerable.elderly,
      vulnerableChildren: current.vulnerable.children,
      vulnerableDisabled: current.vulnerable.disabled,
      vulnerableMedical: current.vulnerable.medical,
    });
    const priority = (dto.priority as Priority) ?? next;

    await this.detailsRepo.manager.query(
      `UPDATE public_incident_details
          SET incident_state = 'PRIORITIZED',
              priority = $2,
              verified_by = $3,
              verified_at = now(),
              verified_source = $4,
              updated_at = now()
        WHERE id = $1`,
      [incidentId, priority, actorId, dto.verifiedSource],
    );
    await this.syncPipeline(current.requestId, 'PRIORITIZED', priority);

    await this.audit.record('ADMIN', actorId, 'DISASTER_INCIDENT_VERIFIED', 'public_incident', incidentId, {
      verifiedSource: dto.verifiedSource,
      priority,
      previousPriority: current.priority,
      note: dto.note ?? null,
    });

    const view = await this.getById(incidentId);
    await this.notify.incidentUpdated(view);
    return view;
  }

  async refer(incidentId: string, dto: ReferIncidentDto, actorId: string): Promise<IncidentView> {
    const current = await this.getById(incidentId);
    if (!canTransitionIncident(current.incidentState, 'REFERRED')) {
      throw new BadRequestException(`Cannot refer an incident in state ${current.incidentState}`);
    }

    await this.detailsRepo.manager.query(
      `UPDATE public_incident_details
          SET incident_state = 'REFERRED', referred_to = $2, referred_at = now(), updated_at = now()
        WHERE id = $1`,
      [incidentId, dto.referredTo],
    );
    await this.syncPipeline(current.requestId, 'REFERRED');

    await this.audit.record('ADMIN', actorId, 'DISASTER_INCIDENT_REFERRED', 'public_incident', incidentId, {
      referredTo: dto.referredTo,
      reason: dto.reason,
    });

    const view = await this.getById(incidentId);
    await this.notify.incidentUpdated(view);
    return view;
  }

  async close(incidentId: string, dto: CloseIncidentDto, actorId: string): Promise<IncidentView> {
    const current = await this.getById(incidentId);
    const target = dto.outcome === 'RESOLVED' ? 'RESOLVED' : 'UNABLE_TO_COMPLETE';
    if (!canTransitionIncident(current.incidentState, target)) {
      throw new BadRequestException(`Cannot close an incident in state ${current.incidentState} as ${target}`);
    }

    await this.detailsRepo.manager.query(
      `UPDATE public_incident_details
          SET incident_state = $2, updated_at = now()
        WHERE id = $1`,
      [incidentId, target],
    );
    await this.syncPipeline(current.requestId, target);

    // DAR §16: a closed request is not proof of a delivered outcome.
    await this.audit.record('ADMIN', actorId, 'DISASTER_INCIDENT_CLOSED', 'public_incident', incidentId, {
      outcome: target,
      proofNote: dto.proofNote,
    });

    const view = await this.getById(incidentId);
    await this.notify.incidentUpdated(view);
    return view;
  }

  async transitionTo(
    incidentId: string,
    target: string,
    actorId: string,
    metadata?: Record<string, any>,
  ): Promise<void> {
    const current = await this.getById(incidentId);
    if (!canTransitionIncident(current.incidentState, target)) {
      throw new BadRequestException(`Invalid incident transition ${current.incidentState} -> ${target}`);
    }
    await this.detailsRepo.manager.query(
      `UPDATE public_incident_details SET incident_state = $2, updated_at = now() WHERE id = $1`,
      [incidentId, target],
    );
    await this.syncPipeline(current.requestId, target);
    await this.audit.record('SYSTEM', actorId, 'DISASTER_INCIDENT_STATE', 'public_incident', incidentId, {
      from: current.incidentState,
      to: target,
      ...(metadata ?? {}),
    });
    await this.notify.incidentUpdated(await this.getById(incidentId));
  }

  private async syncPipeline(requestId: string, state: string, priority?: Priority): Promise<void> {
    const pipeline = PIPELINE_STATUS_FOR[state as keyof typeof PIPELINE_STATUS_FOR];
    if (!pipeline) return;
    const update: Partial<PublicServiceRequestEntity> = { status: pipeline };
    if (priority) update.urgency = PRIORITY_URGENCY[priority];
    try {
      await this.requestRepo.update({ id: requestId }, update);
    } catch (err) {
      this.logger.warn(`Could not sync request ${requestId}: ${formatUnknownError(err)}`);
    }
  }

  /* -------------------------------------------------------------- helpers */

  async findIncidentIdByRequest(requestId: string): Promise<string | null> {
    const row = await this.detailsRepo.findOne({ where: { request_id: requestId } });
    return row?.id ?? null;
  }

  async activeAssignmentsFor(providerId: string): Promise<number> {
    const row = await this.assignmentRepo
      .createQueryBuilder('a')
      .where('a.provider_id = :providerId', { providerId })
      .andWhere('a.status IN (:...statuses)', {
        statuses: ['ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'IN_PROGRESS'],
      })
      .getCount();
    return row;
  }

  async providerCapabilities(providerId: string): Promise<string[]> {
    const rows = await this.capabilityRepo
      .createQueryBuilder('c')
      .where('c.provider_id = :providerId', { providerId })
      .andWhere('c.status = :status', { status: 'ACTIVE' })
      .andWhere('(c.expires_at IS NULL OR c.expires_at > now())')
      .getMany();
    return rows.map((row) => row.capability);
  }

  async providerAvailability(providerId: string): Promise<PublicProviderAvailabilityEntity | null> {
    return this.availabilityRepo.findOne({ where: { provider_id: providerId } });
  }

  async providerById(providerId: string): Promise<PublicProviderEntity | null> {
    return this.providerRepo.findOne({ where: { id: providerId } });
  }

  /** Distance in metres from a team's last known position to the incident. */
  async distanceFromProvider(incidentId: string, providerId: string): Promise<number | null> {
    const rows = await this.detailsRepo.manager.query(
      `SELECT ST_Distance(i.geom, pa.geom) AS distance
         FROM public_incident_details i
         JOIN public_provider_availability pa ON pa.provider_id = $2
        WHERE i.id = $1 AND i.geom IS NOT NULL AND pa.geom IS NOT NULL`,
      [incidentId, providerId],
    );
    return rows.length ? Number(rows[0].distance) : null;
  }

  async haversineForTest(lat1: number, lng1: number, lat2: number, lng2: number): Promise<number> {
    return haversineMeters(lat1, lng1, lat2, lng2);
  }

  /** Exposed for the retention worker and admin dashboard. */
  readonly states = INCIDENT_STATES;
}
