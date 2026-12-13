import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { PublicShelterEntity } from './entities/public-shelter.entity';
import { CreateShelterDto } from './disaster-response.dtos';
import { SHELTER_KINDS, SHELTER_STATUSES } from './disaster-response.constants';

export interface ShelterView {
  id: string;
  kind: string;
  name: string;
  addressText: string | null;
  lat: number | null;
  lng: number | null;
  capacity: number | null;
  occupancy: number | null;
  status: string;
  contactPhone: string | null;
  sourceName: string | null;
  observedAt: Date | null;
  confidence: string;
  verifiedAt: Date | null;
  updatedAt: Date;
}

/**
 * Shelters / relief distribution points (DAR §5.1, §9.2).
 *
 * Every record carries its source, observation time and confidence, because a
 * shelter that "looks open" on a map is useless (and dangerous) if the data is
 * three days old and unverified.
 */
@Injectable()
export class DisasterLocationService {
  constructor(
    @InjectRepository(PublicShelterEntity)
    private readonly repo: Repository<PublicShelterEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  async create(dto: CreateShelterDto, actorId: string): Promise<ShelterView> {
    if (!(SHELTER_KINDS as readonly string[]).includes(dto.kind)) {
      throw new BadRequestException(`Unknown shelter kind ${dto.kind}`);
    }
    const status = dto.status ?? 'OPEN';
    if (!(SHELTER_STATUSES as readonly string[]).includes(status)) {
      throw new BadRequestException(`Unknown shelter status ${status}`);
    }

    const rows = await this.repo.manager.query(
      `INSERT INTO public_shelters
         (kind, organization_id, name, address_text, geom, capacity, occupancy, status,
          contact_phone, source_name, observed_at, confidence)
       VALUES ($1, $2::uuid, $3, $4,
               ST_SetSRID(ST_MakePoint($6, $5), 4326)::geography,
               $7, $8, $9, $10, $11, now(), $12)
       RETURNING id`,
      [
        dto.kind,
        dto.organizationId ?? null,
        dto.name,
        dto.addressText ?? null,
        dto.lat,
        dto.lng,
        dto.capacity ?? null,
        dto.occupancy ?? null,
        status,
        dto.contactPhone ?? null,
        dto.sourceName ?? null,
        'FIELD_REPORT',
      ],
    );

    await this.audit.record('ORG_MEMBER', actorId, 'DISASTER_SHELTER_CREATED', 'public_shelter', rows[0].id, {
      kind: dto.kind,
      name: dto.name,
    });

    return this.get(rows[0].id);
  }

  async get(shelterId: string): Promise<ShelterView> {
    const rows = await this.repo.manager.query(
      `SELECT id, kind, name, address_text, capacity, occupancy, status, contact_phone,
              source_name, observed_at, confidence, verified_at, updated_at,
              ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng
         FROM public_shelters WHERE id = $1`,
      [shelterId],
    );
    if (!rows.length) throw new NotFoundException('Shelter not found');
    return this.toView(rows[0]);
  }

  async list(filter?: { kind?: string; status?: string }): Promise<ShelterView[]> {
    const params: any[] = [];
    const where: string[] = [];
    if (filter?.kind) {
      params.push(filter.kind);
      where.push(`kind = $${params.length}`);
    }
    if (filter?.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }

    const rows = await this.repo.manager.query(
      `SELECT id, kind, name, address_text, capacity, occupancy, status, contact_phone,
              source_name, observed_at, confidence, verified_at, updated_at,
              ST_Y(geom::geometry) AS lat, ST_X(geom::geometry) AS lng
         FROM public_shelters
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY
          CASE status WHEN 'OPEN' THEN 1 WHEN 'FULL' THEN 2 ELSE 3 END,
          name ASC
        LIMIT 300`,
      params,
    );
    return rows.map((row) => this.toView(row));
  }

  async updateStatus(
    shelterId: string,
    status: string,
    occupancy: number | undefined,
    actorId: string,
  ): Promise<ShelterView> {
    if (!(SHELTER_STATUSES as readonly string[]).includes(status)) {
      throw new BadRequestException(`Unknown shelter status ${status}`);
    }
    await this.repo.manager.query(
      `UPDATE public_shelters
          SET status = $2,
              occupancy = COALESCE($3, occupancy),
              observed_at = now(),
              updated_at = now()
        WHERE id = $1`,
      [shelterId, status, occupancy ?? null],
    );
    await this.audit.record('ORG_MEMBER', actorId, 'DISASTER_SHELTER_STATUS', 'public_shelter', shelterId, {
      status,
      occupancy: occupancy ?? null,
    });
    return this.get(shelterId);
  }

  private toView(row: any): ShelterView {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      addressText: row.address_text,
      lat: row.lat === null ? null : Number(row.lat),
      lng: row.lng === null ? null : Number(row.lng),
      capacity: row.capacity,
      occupancy: row.occupancy,
      status: row.status,
      contactPhone: row.contact_phone,
      sourceName: row.source_name,
      observedAt: row.observed_at,
      confidence: row.confidence,
      verifiedAt: row.verified_at,
      updatedAt: row.updated_at,
    };
  }
}
