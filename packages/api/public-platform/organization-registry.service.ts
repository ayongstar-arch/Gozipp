import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicOrganizationEntity } from './entities/public-organization.entity';
import { PublicOrganizationMemberEntity } from './entities/public-organization-member.entity';
import { PublicAuditService } from './public-audit.service';
import { CreateOrganizationDto, AddOrganizationMemberDto } from './dtos';

const TERMINAL = 'REVOKED';

/** PENDING -> ACTIVE -> SUSPENDED -> REVOKED (terminal). ACTIVE <-> SUSPENDED is reversible. */
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['ACTIVE', 'REVOKED'],
  ACTIVE: ['SUSPENDED', 'REVOKED'],
  SUSPENDED: ['ACTIVE', 'REVOKED'],
  REVOKED: [],
};

@Injectable()
export class OrganizationRegistryService {
  constructor(
    @InjectRepository(PublicOrganizationEntity)
    private readonly orgRepo: Repository<PublicOrganizationEntity>,
    @InjectRepository(PublicOrganizationMemberEntity)
    private readonly memberRepo: Repository<PublicOrganizationMemberEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  async create(dto: CreateOrganizationDto, actorId: string): Promise<PublicOrganizationEntity> {
    const org = this.orgRepo.create({
      name: dto.name.trim(),
      primary_domain: dto.primaryDomain || 'OTHER',
      contact_name: dto.contactName ?? null,
      contact_phone: dto.contactPhone ?? null,
      contact_email: dto.contactEmail ?? null,
      notes: dto.notes ?? null,
      status: 'PENDING',
    });
    const saved = await this.orgRepo.save(org);
    await this.audit.record('ADMIN', actorId, 'ORGANIZATION_CREATED', 'public_organization', saved.id, { name: saved.name });
    return saved;
  }

  async findOne(id: string): Promise<PublicOrganizationEntity> {
    const org = await this.orgRepo.findOne({ where: { id } });
    if (!org) throw new NotFoundException('Organization not found');
    return org;
  }

  async list(filter?: { status?: string; domain?: string }): Promise<PublicOrganizationEntity[]> {
    const qb = this.orgRepo.createQueryBuilder('o');
    if (filter?.status) qb.andWhere('o.status = :status', { status: filter.status });
    if (filter?.domain) qb.andWhere('o.primary_domain = :domain', { domain: filter.domain });
    return qb.orderBy('o.created_at', 'DESC').getMany();
  }

  async setStatus(id: string, nextStatus: string, actorId: string, reason?: string): Promise<PublicOrganizationEntity> {
    const org = await this.findOne(id);
    if (org.status === TERMINAL) {
      throw new BadRequestException('Organization is revoked; this cannot be changed');
    }
    const allowed = ALLOWED_TRANSITIONS[org.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new BadRequestException(`Cannot move organization from ${org.status} to ${nextStatus}`);
    }
    org.status = nextStatus;
    if (reason) org.notes = `${org.notes ? org.notes + '\n' : ''}[${nextStatus}] ${reason}`;
    const saved = await this.orgRepo.save(org);
    await this.audit.record('ADMIN', actorId, `ORGANIZATION_${nextStatus}`, 'public_organization', id, { reason });
    return saved;
  }

  async addMember(organizationId: string, dto: AddOrganizationMemberDto, actorId: string): Promise<PublicOrganizationMemberEntity> {
    const org = await this.findOne(organizationId);
    if (org.status === TERMINAL) {
      throw new BadRequestException('Cannot add a member to a revoked organization');
    }
    const existing = await this.memberRepo.findOne({ where: { organization_id: organizationId, phone: dto.phone } });
    if (existing) throw new BadRequestException('This phone number is already a member of this organization');
    const member = this.memberRepo.create({
      organization_id: organizationId,
      display_name: dto.displayName.trim(),
      phone: dto.phone,
      role_in_org: dto.roleInOrg || 'STAFF',
      linked_admin_id: dto.linkedAdminId ?? null,
      linked_passenger_id: dto.linkedPassengerId ?? null,
      status: 'ACTIVE',
    });
    const saved = await this.memberRepo.save(member);
    await this.audit.record('ADMIN', actorId, 'ORGANIZATION_MEMBER_ADDED', 'public_organization_member', saved.id, { organizationId, phone: dto.phone });
    return saved;
  }

  async listMembers(organizationId: string): Promise<PublicOrganizationMemberEntity[]> {
    await this.findOne(organizationId);
    return this.memberRepo.find({ where: { organization_id: organizationId }, order: { created_at: 'ASC' } });
  }

  /** Used by the organization-scope guard: is this phone an active member of this org? */
  async isActiveMember(organizationId: string, phone: string): Promise<boolean> {
    const member = await this.memberRepo.findOne({ where: { organization_id: organizationId, phone, status: 'ACTIVE' } });
    return !!member;
  }
}
