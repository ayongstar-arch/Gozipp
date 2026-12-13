import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicProviderEntity } from '../public-platform/entities/public-provider.entity';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { PublicProviderAvailabilityEntity } from './entities/public-provider-availability.entity';
import { SetAvailabilityDto } from './disaster-response.dtos';
import { AVAILABILITY_STATES } from './disaster-response.constants';
import { DisasterNotifyService } from './disaster-notify.service';

/**
 * Operational availability of a team (DAR §6.3).
 *
 * Administrative status stays on public_providers.status; this table only holds
 * "can this team take work right now, and where was it last seen".
 */
@Injectable()
export class DisasterAvailabilityService {
  constructor(
    @InjectRepository(PublicProviderAvailabilityEntity)
    private readonly repo: Repository<PublicProviderAvailabilityEntity>,
    @InjectRepository(PublicProviderEntity)
    private readonly providerRepo: Repository<PublicProviderEntity>,
    private readonly audit: PublicAuditService,
    private readonly notify: DisasterNotifyService,
  ) {}

  async set(providerId: string, dto: SetAvailabilityDto, actorId: string): Promise<PublicProviderAvailabilityEntity> {
    if (!(AVAILABILITY_STATES as readonly string[]).includes(dto.status)) {
      throw new BadRequestException(`Unknown availability state ${dto.status}`);
    }

    const provider = await this.providerRepo.findOne({ where: { id: providerId } });
    if (!provider) throw new NotFoundException('Provider not found');
    if (provider.status !== 'ACTIVE') {
      throw new BadRequestException(
        `Provider must be ACTIVE before it can report availability (current status: ${provider.status})`,
      );
    }

    const hasPoint = dto.lat != null && dto.lng != null;
    const rows = await this.repo.manager.query(
      `INSERT INTO public_provider_availability (provider_id, status, reason, lat, lng, geom, available_at)
       VALUES ($1, $2, $3, $4, $5,
               CASE WHEN $4 IS NULL OR $5 IS NULL THEN NULL
                    ELSE ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography END,
               CASE WHEN $2 = 'AVAILABLE' THEN now() ELSE NULL END)
       ON CONFLICT (provider_id) DO UPDATE
         SET status = EXCLUDED.status,
             reason = EXCLUDED.reason,
             lat = COALESCE(EXCLUDED.lat, public_provider_availability.lat),
             lng = COALESCE(EXCLUDED.lng, public_provider_availability.lng),
             geom = COALESCE(EXCLUDED.geom, public_provider_availability.geom),
             available_at = CASE WHEN EXCLUDED.status = 'AVAILABLE'
                                 THEN now() ELSE public_provider_availability.available_at END,
             updated_at = now()
       RETURNING *`,
      [
        providerId,
        dto.status,
        dto.reason ?? null,
        hasPoint ? dto.lat : null,
        hasPoint ? dto.lng : null,
      ],
    );

    await this.audit.record('PROVIDER', actorId, 'DISASTER_AVAILABILITY_CHANGED', 'public_provider', providerId, {
      status: dto.status,
      reason: dto.reason ?? null,
    });
    await this.notify.teamAvailability(provider.organization_id ?? null, {
      providerId,
      status: dto.status,
      hasPosition: hasPoint,
    });

    return rows[0];
  }

  async get(providerId: string): Promise<PublicProviderAvailabilityEntity | null> {
    return this.repo.findOne({ where: { provider_id: providerId } });
  }

  async listAvailable(): Promise<PublicProviderAvailabilityEntity[]> {
    return this.repo.find({ where: { status: 'AVAILABLE' }, take: 500 });
  }

  /**
   * A team that has not been heard from for hours is not "available" any more.
   * Called by the retention worker so dispatch never offers work to a stale team.
   */
  async expireStale(maxAgeHours = 6): Promise<number> {
    const result = await this.repo.manager.query(
      `UPDATE public_provider_availability
          SET status = 'OFFLINE',
              reason = COALESCE(reason, 'no position update'),
              updated_at = now()
        WHERE status = 'AVAILABLE'
          AND updated_at < now() - ($1 || ' hours')::interval
        RETURNING provider_id`,
      [String(maxAgeHours)],
    );
    return Array.isArray(result) ? result.length : 0;
  }
}
