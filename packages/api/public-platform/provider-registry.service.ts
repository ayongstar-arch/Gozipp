import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicProviderEntity } from './entities/public-provider.entity';
import { PublicOrganizationEntity } from './entities/public-organization.entity';
import { PublicAuditService } from './public-audit.service';
import { RegisterProviderDto } from './dtos';

@Injectable()
export class ProviderRegistryService {
  constructor(
    @InjectRepository(PublicProviderEntity)
    private readonly providerRepo: Repository<PublicProviderEntity>,
    @InjectRepository(PublicOrganizationEntity)
    private readonly orgRepo: Repository<PublicOrganizationEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  async register(dto: RegisterProviderDto, actorId: string): Promise<PublicProviderEntity> {
    if (dto.category !== 'INDIVIDUAL' && !dto.organizationId) {
      throw new BadRequestException('organizationId is required for this provider category');
    }
    if (dto.organizationId) {
      const org = await this.orgRepo.findOne({ where: { id: dto.organizationId } });
      if (!org) throw new NotFoundException('Organization not found');
      if (org.status !== 'ACTIVE') {
        throw new BadRequestException('Organization must be ACTIVE before it can register providers');
      }
    }
    const existing = await this.providerRepo.findOne({ where: { phone: dto.phone } });
    if (existing) throw new BadRequestException('A provider with this phone number already exists');

    const provider = this.providerRepo.create({
      category: dto.category,
      organization_id: dto.organizationId ?? null,
      linked_driver_id: dto.linkedDriverId ?? null,
      display_name: dto.displayName.trim(),
      phone: dto.phone,
      status: 'APPLIED',
      eligible_domains: [],
    });
    const saved = await this.providerRepo.save(provider);
    await this.audit.record('ADMIN', actorId, 'PROVIDER_REGISTERED', 'public_provider', saved.id, {
      category: dto.category,
      organizationId: dto.organizationId,
    });
    return saved;
  }

  async findOne(id: string): Promise<PublicProviderEntity> {
    const provider = await this.providerRepo.findOne({ where: { id } });
    if (!provider) throw new NotFoundException('Provider not found');
    return provider;
  }

  async list(filter?: { status?: string; category?: string; organizationId?: string }): Promise<PublicProviderEntity[]> {
    const qb = this.providerRepo.createQueryBuilder('p');
    if (filter?.status) qb.andWhere('p.status = :status', { status: filter.status });
    if (filter?.category) qb.andWhere('p.category = :category', { category: filter.category });
    if (filter?.organizationId) qb.andWhere('p.organization_id = :organizationId', { organizationId: filter.organizationId });
    return qb.orderBy('p.created_at', 'DESC').getMany();
  }
}
