import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicServiceRequestEntity } from './entities/public-service-request.entity';
import { PublicAssignmentEntity } from './entities/public-assignment.entity';
import { PublicProviderEntity } from './entities/public-provider.entity';
import { PublicOrganizationEntity } from './entities/public-organization.entity';
import { OrganizationRegistryService } from './organization-registry.service';
import { PublicAuditService } from './public-audit.service';
import { CreateServiceRequestDto } from './dtos';

/**
 * GOZIPP Public — Stage 3a generic dispatch: the request/assignment model proposed in the
 * Stage 1 Design Blueprint (section 2), implemented for RESIDENCE, HOSPITAL and COMMUNITY
 * per the approved sequencing (blueprint section 11).
 *
 * EMERGENCY is deliberately NOT a supported domain here — it is blocked pending open
 * decisions D1 (shared MOTO/Public driver identity) and D3 (legal/regulatory review).
 * TRANSIT has no request flow in Phase 1 (read-only via Service Catalog/Service Area).
 *
 * Every action here is admin/ops-operated (a dispatcher model): no public-provider-facing
 * authentication exists yet, so a provider's own accept/decline/progress update is recorded
 * by an operator on the provider's behalf, not by the provider signing in. Building
 * provider self-service is a later, separate scope decision.
 *
 * This service never calls FairQueueService, never writes a win:* Redis key, and never
 * writes to the trips table — per the Stage 0 MOTO Preservation rules. It manages its own
 * assignment state entirely in public_service_assignments, independent of any MOTO
 * driver:<id>:active_assignment key.
 */
const DISPATCH_DOMAINS = ['RESIDENCE', 'HOSPITAL', 'COMMUNITY'];
const MEMBERSHIP_REQUIRED_DOMAINS = ['RESIDENCE'];
const TERMINAL_REQUEST_STATUSES = ['COMPLETED', 'CANCELLED', 'UNFULFILLED'];

@Injectable()
export class DispatchService {
  constructor(
    @InjectRepository(PublicServiceRequestEntity)
    private readonly requestRepo: Repository<PublicServiceRequestEntity>,
    @InjectRepository(PublicAssignmentEntity)
    private readonly assignmentRepo: Repository<PublicAssignmentEntity>,
    @InjectRepository(PublicProviderEntity)
    private readonly providerRepo: Repository<PublicProviderEntity>,
    @InjectRepository(PublicOrganizationEntity)
    private readonly orgRepo: Repository<PublicOrganizationEntity>,
    private readonly orgs: OrganizationRegistryService,
    private readonly audit: PublicAuditService,
  ) {}

  async createRequest(dto: CreateServiceRequestDto, actorId: string): Promise<PublicServiceRequestEntity> {
    if (!DISPATCH_DOMAINS.includes(dto.domain)) {
      throw new BadRequestException(
        `${dto.domain} is not a supported dispatch domain yet. EMERGENCY is blocked pending open ` +
          'decisions D1/D3 (Stage 1 blueprint); TRANSIT has no request flow in Phase 1.',
      );
    }

    if (MEMBERSHIP_REQUIRED_DOMAINS.includes(dto.domain)) {
      if (!dto.organizationId) {
        throw new BadRequestException(`organizationId is required for ${dto.domain} requests`);
      }
      const isMember = await this.orgs.isActiveMember(dto.organizationId, dto.requesterPhone);
      if (!isMember) {
        throw new BadRequestException('Requester is not an active member of this organization');
      }
    } else if (dto.organizationId) {
      const org = await this.orgRepo.findOne({ where: { id: dto.organizationId } });
      if (!org) throw new NotFoundException('Organization not found');
    }

    const row = this.requestRepo.create({
      domain: dto.domain,
      service_type_id: dto.serviceTypeId ?? null,
      organization_id: dto.organizationId ?? null,
      requester_phone: dto.requesterPhone,
      pickup_lat: dto.pickupLat ?? null,
      pickup_lng: dto.pickupLng ?? null,
      need_description: dto.needDescription ?? null,
      scheduled_for: dto.scheduledFor ? new Date(dto.scheduledFor) : null,
      urgency: dto.urgency || 'NORMAL',
      status: 'REQUESTED',
    });
    const saved = await this.requestRepo.save(row);
    await this.audit.record('ADMIN', actorId, 'SERVICE_REQUEST_CREATED', 'public_service_request', saved.id, {
      domain: saved.domain,
    });
    return saved;
  }

  async findOne(id: string): Promise<PublicServiceRequestEntity> {
    const req = await this.requestRepo.findOne({ where: { id } });
    if (!req) throw new NotFoundException('Service request not found');
    return req;
  }

  async list(filter?: { domain?: string; organizationId?: string; status?: string }): Promise<PublicServiceRequestEntity[]> {
    const qb = this.requestRepo.createQueryBuilder('r');
    if (filter?.domain) qb.andWhere('r.domain = :domain', { domain: filter.domain });
    if (filter?.organizationId) qb.andWhere('r.organization_id = :organizationId', { organizationId: filter.organizationId });
    if (filter?.status) qb.andWhere('r.status = :status', { status: filter.status });
    return qb.orderBy('r.created_at', 'DESC').getMany();
  }

  async listAssignments(requestId: string): Promise<PublicAssignmentEntity[]> {
    return this.assignmentRepo.find({ where: { request_id: requestId }, order: { created_at: 'DESC' } });
  }

  /** Dispatcher action: assign an eligible, ACTIVE provider to a request still open for matching. */
  async assign(requestId: string, providerId: string, actorId: string): Promise<PublicAssignmentEntity> {
    const request = await this.findOne(requestId);
    if (!['REQUESTED', 'MATCHING'].includes(request.status)) {
      throw new BadRequestException(`Cannot assign a provider to a request with status ${request.status}`);
    }

    const provider = await this.providerRepo.findOne({ where: { id: providerId } });
    if (!provider) throw new NotFoundException('Provider not found');
    if (provider.status !== 'ACTIVE') {
      throw new BadRequestException(`Provider must be ACTIVE to receive an assignment (current status: ${provider.status})`);
    }
    if (!(provider.eligible_domains || []).includes(request.domain)) {
      throw new BadRequestException(`Provider is not eligible for the ${request.domain} domain`);
    }

    const assignment = await this.assignmentRepo.save(
      this.assignmentRepo.create({ request_id: requestId, provider_id: providerId, status: 'ASSIGNED' }),
    );
    request.status = 'ASSIGNED';
    await this.requestRepo.save(request);
    await this.audit.record('ADMIN', actorId, 'REQUEST_ASSIGNED', 'public_service_request', requestId, { providerId });
    return assignment;
  }

  /**
   * Records the provider's accept/decline (relayed by an operator — see class doc).
   * ACCEPT is the only outcome that may ever be shown to a requester as confirmed help.
   */
  async respond(assignmentId: string, decision: 'ACCEPT' | 'DECLINE', actorId: string): Promise<PublicAssignmentEntity> {
    const assignment = await this.getAssignment(assignmentId);
    if (assignment.status !== 'ASSIGNED') {
      throw new BadRequestException(`Cannot respond to an assignment with status ${assignment.status}`);
    }
    const request = await this.findOne(assignment.request_id);

    if (decision === 'ACCEPT') {
      assignment.status = 'ACCEPTED';
      assignment.accepted_at = new Date();
      request.status = 'ACCEPTED';
      await this.audit.record('PROVIDER', actorId, 'ASSIGNMENT_ACCEPTED', 'public_service_assignment', assignmentId, {});
    } else {
      assignment.status = 'DECLINED';
      assignment.resolved_at = new Date();
      // Back to MATCHING so a dispatcher can assign a different provider.
      request.status = 'MATCHING';
      await this.audit.record('PROVIDER', actorId, 'ASSIGNMENT_DECLINED', 'public_service_assignment', assignmentId, {});
    }
    await this.assignmentRepo.save(assignment);
    await this.requestRepo.save(request);
    return assignment;
  }

  async updateProgress(assignmentId: string, status: 'EN_ROUTE' | 'IN_PROGRESS' | 'COMPLETED' | 'ARRIVED' | 'ABORTED', actorId: string): Promise<PublicAssignmentEntity> {
    const assignment = await this.getAssignment(assignmentId);
    const allowedFrom: Record<string, string[]> = {
      EN_ROUTE: ['ACCEPTED', 'ARRIVED'],
      IN_PROGRESS: ['ACCEPTED', 'EN_ROUTE', 'ABORTED'],
      COMPLETED: ['ACCEPTED', 'EN_ROUTE', 'IN_PROGRESS'],
      ARRIVED: ['IN_PROGRESS'],
      ABORTED: [], // terminal: cannot transition from ABORTED
    };
    if (!allowedFrom[status].includes(assignment.status)) {
      throw new BadRequestException(`Cannot move an assignment from ${assignment.status} to ${status}`);
    }
    assignment.status = status;
    if (status === 'COMPLETED') assignment.resolved_at = new Date();
    if (status === 'ABORTED') assignment.resolved_at = new Date();
    await this.assignmentRepo.save(assignment);

    const request = await this.findOne(assignment.request_id);
    request.status = status;
    await this.requestRepo.save(request);
    await this.audit.record('PROVIDER', actorId, `ASSIGNMENT_${status}`, 'public_service_assignment', assignmentId, {});
    return assignment;
  }

  /** Dispatcher action when no eligible provider is available — per the blueprint, this is the
   *  only outcome for an unmatched request; it is never silently reassigned to an ineligible vehicle. */
  async markUnfulfilled(requestId: string, reason: string | undefined, actorId: string): Promise<PublicServiceRequestEntity> {
    const request = await this.findOne(requestId);
    if (!['REQUESTED', 'MATCHING'].includes(request.status)) {
      throw new BadRequestException(`Cannot mark a request with status ${request.status} as unfulfilled`);
    }
    request.status = 'UNFULFILLED';
    request.cancel_reason = reason ?? null;
    const saved = await this.requestRepo.save(request);
    await this.audit.record('ADMIN', actorId, 'SERVICE_REQUEST_UNFULFILLED', 'public_service_request', requestId, { reason });
    return saved;
  }

  async cancel(requestId: string, reason: string | undefined, actorId: string): Promise<PublicServiceRequestEntity> {
    const request = await this.findOne(requestId);
    if (TERMINAL_REQUEST_STATUSES.includes(request.status)) {
      throw new BadRequestException(`Cannot cancel a request with status ${request.status}`);
    }
    request.status = 'CANCELLED';
    request.cancel_reason = reason ?? null;
    const saved = await this.requestRepo.save(request);
    await this.audit.record('ADMIN', actorId, 'SERVICE_REQUEST_CANCELLED', 'public_service_request', requestId, { reason });
    return saved;
  }

  private async getAssignment(id: string): Promise<PublicAssignmentEntity> {
    const assignment = await this.assignmentRepo.findOne({ where: { id } });
    if (!assignment) throw new NotFoundException('Assignment not found');
    return assignment;
  }
}
