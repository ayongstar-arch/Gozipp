import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicServiceTypeEntity } from './entities/public-service-type.entity';
import { PublicAuditService } from './public-audit.service';
import { CreateServiceTypeDto } from './dtos';

@Injectable()
export class ServiceCatalogService {
  constructor(
    @InjectRepository(PublicServiceTypeEntity)
    private readonly repo: Repository<PublicServiceTypeEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  async create(dto: CreateServiceTypeDto, actorId: string): Promise<PublicServiceTypeEntity> {
    const existing = await this.repo.findOne({ where: { code: dto.code } });
    if (existing) throw new BadRequestException(`Service type code "${dto.code}" already exists`);
    const row = this.repo.create({
      domain: dto.domain,
      code: dto.code,
      name_th: dto.nameTh,
      name_en: dto.nameEn,
      required_verification_types: dto.requiredVerificationTypes || [],
      is_active: true,
    });
    const saved = await this.repo.save(row);
    await this.audit.record('ADMIN', actorId, 'SERVICE_TYPE_CREATED', 'public_service_type', saved.id, { code: dto.code, domain: dto.domain });
    return saved;
  }

  async list(filter?: { domain?: string; activeOnly?: boolean }): Promise<PublicServiceTypeEntity[]> {
    const qb = this.repo.createQueryBuilder('s');
    if (filter?.domain) qb.andWhere('s.domain = :domain', { domain: filter.domain });
    if (filter?.activeOnly) qb.andWhere('s.is_active = true');
    return qb.orderBy('s.domain', 'ASC').addOrderBy('s.code', 'ASC').getMany();
  }

  async findOne(id: string): Promise<PublicServiceTypeEntity> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('Service type not found');
    return row;
  }

  async setActive(id: string, isActive: boolean, actorId: string): Promise<PublicServiceTypeEntity> {
    const row = await this.findOne(id);
    row.is_active = isActive;
    const saved = await this.repo.save(row);
    await this.audit.record('ADMIN', actorId, isActive ? 'SERVICE_TYPE_ENABLED' : 'SERVICE_TYPE_DISABLED', 'public_service_type', id, {});
    return saved;
  }
}
