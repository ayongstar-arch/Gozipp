import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicServiceAreaEntity } from './entities/public-service-area.entity';
import { PublicOrganizationEntity } from './entities/public-organization.entity';
import { PublicAuditService } from './public-audit.service';
import { CreateServiceAreaDto } from './dtos';

@Injectable()
export class ServiceAreaService {
  constructor(
    @InjectRepository(PublicServiceAreaEntity)
    private readonly repo: Repository<PublicServiceAreaEntity>,
    @InjectRepository(PublicOrganizationEntity)
    private readonly orgRepo: Repository<PublicOrganizationEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  async create(dto: CreateServiceAreaDto, actorId: string): Promise<PublicServiceAreaEntity> {
    if (dto.organizationId) {
      const org = await this.orgRepo.findOne({ where: { id: dto.organizationId } });
      if (!org) throw new NotFoundException('Organization not found');
    }
    const row = this.repo.create({
      organization_id: dto.organizationId ?? null,
      service_type_id: dto.serviceTypeId ?? null,
      name: dto.name,
      center_lat: dto.centerLat,
      center_lng: dto.centerLng,
      radius_m: dto.radiusM ?? 2000,
      is_active: true,
    });
    const saved = await this.repo.save(row);
    await this.audit.record('ADMIN', actorId, 'SERVICE_AREA_CREATED', 'public_service_area', saved.id, {
      organizationId: dto.organizationId,
    });
    return saved;
  }

  async list(filter?: { organizationId?: string; serviceTypeId?: string; activeOnly?: boolean }): Promise<PublicServiceAreaEntity[]> {
    const qb = this.repo.createQueryBuilder('a');
    if (filter?.organizationId) qb.andWhere('a.organization_id = :organizationId', { organizationId: filter.organizationId });
    if (filter?.serviceTypeId) qb.andWhere('a.service_type_id = :serviceTypeId', { serviceTypeId: filter.serviceTypeId });
    if (filter?.activeOnly) qb.andWhere('a.is_active = true');
    return qb.orderBy('a.created_at', 'DESC').getMany();
  }

  async findOne(id: string): Promise<PublicServiceAreaEntity> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new NotFoundException('Service area not found');
    return row;
  }

  async setActive(id: string, isActive: boolean, actorId: string): Promise<PublicServiceAreaEntity> {
    const row = await this.findOne(id);
    row.is_active = isActive;
    const saved = await this.repo.save(row);
    await this.audit.record('ADMIN', actorId, isActive ? 'SERVICE_AREA_ENABLED' : 'SERVICE_AREA_DISABLED', 'public_service_area', id, {});
    return saved;
  }

  /** Haversine distance in meters — same formula as driver.service.ts, kept local to avoid coupling the two domains. */
  private distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371e3;
    const toRad = (d: number) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /** Active areas whose radius covers the given point (center+radius only; boundary polygon is not evaluated yet). */
  async findContaining(lat: number, lng: number): Promise<PublicServiceAreaEntity[]> {
    if (Number.isNaN(lat) || Number.isNaN(lng)) throw new BadRequestException('Invalid coordinates');
    const active = await this.repo.find({ where: { is_active: true } });
    return active.filter((area) => this.distanceMeters(lat, lng, area.center_lat, area.center_lng) <= area.radius_m);
  }
}
