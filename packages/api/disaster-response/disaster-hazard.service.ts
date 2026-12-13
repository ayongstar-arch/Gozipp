import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { PublicHazardZoneEntity } from './entities/public-hazard-zone.entity';
import { CreateHazardZoneDto } from './disaster-response.dtos';
import { HAZARD_KINDS, HAZARD_SOURCE_KINDS } from './disaster-response.constants';

/**
 * Hazard evidence (DAR §7.4, §9.2).
 *
 * ADR-D5: with no official flood feed wired in, every row is a field report or
 * a dispatcher entry, and every row records source, time and confidence. The
 * absence of a row is never treated as "safe" by the safety gate.
 */
@Injectable()
export class DisasterHazardService {
  constructor(
    @InjectRepository(PublicHazardZoneEntity)
    private readonly repo: Repository<PublicHazardZoneEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  async create(dto: CreateHazardZoneDto, actorId: string): Promise<PublicHazardZoneEntity> {
    if (!(HAZARD_KINDS as readonly string[]).includes(dto.kind)) {
      throw new BadRequestException(`Unknown hazard kind ${dto.kind}`);
    }
    if (!(HAZARD_SOURCE_KINDS as readonly string[]).includes(dto.sourceKind)) {
      throw new BadRequestException(`Unknown hazard source kind ${dto.sourceKind}`);
    }

    const rows = await this.repo.manager.query(
      `INSERT INTO public_hazard_zones
         (kind, geom, severity, passable, source_name, source_kind, confidence, observed_at, expires_at, created_by)
       VALUES ($1,
               ST_Buffer(ST_SetSRID(ST_MakePoint($3, $2), 4326)::geography, $4)::geometry::geography,
               $5, $6, $7, $8, $9, now(),
               CASE WHEN $10::text IS NULL THEN NULL ELSE $10::timestamptz END,
               $11::uuid)
       RETURNING *`,
      [
        dto.kind,
        dto.lat,
        dto.lng,
        dto.radiusMeters,
        dto.severity ?? 2,
        dto.passable ?? false,
        dto.sourceName,
        dto.sourceKind,
        dto.confidence ?? 'FIELD_REPORT',
        dto.expiresAt ?? null,
        actorId,
      ],
    );

    await this.audit.record('ADMIN', actorId, 'DISASTER_HAZARD_CREATED', 'public_hazard_zone', rows[0].id, {
      kind: dto.kind,
      severity: dto.severity ?? 2,
      passable: dto.passable ?? false,
      sourceKind: dto.sourceKind,
      sourceName: dto.sourceName,
    });

    return rows[0];
  }

  async listActive(): Promise<PublicHazardZoneEntity[]> {
    return this.repo
      .createQueryBuilder('h')
      .where('h.expires_at IS NULL OR h.expires_at > now()')
      .orderBy('h.observed_at', 'DESC')
      .take(500)
      .getMany();
  }

  /** Zones stop being evidence once expired; a stale flood polygon must not block forever. */
  async expireSweep(): Promise<number> {
    const result = await this.repo.manager.query(
      `DELETE FROM public_hazard_zones
        WHERE expires_at IS NOT NULL AND expires_at < now() - interval '1 day'
        RETURNING id`,
    );
    return Array.isArray(result) ? result.length : 0;
  }
}
