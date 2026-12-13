import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicProviderEntity } from '../public-platform/entities/public-provider.entity';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { PublicProviderCapabilityEntity } from './entities/public-provider-capability.entity';
import { UpsertCapabilityDto } from './disaster-response.dtos';
import { CAPABILITIES, CAPABILITY_EXPIRY_WARNING_DAYS } from './disaster-response.constants';

/**
 * Capability register (DAR §4, §6.2).
 *
 * A capability is evidence of training/equipment, never a professional licence
 * claim. Only ACTIVE and unexpired capabilities are offered by dispatch.
 */
@Injectable()
export class DisasterCapabilityService {
  constructor(
    @InjectRepository(PublicProviderCapabilityEntity)
    private readonly repo: Repository<PublicProviderCapabilityEntity>,
    @InjectRepository(PublicProviderEntity)
    private readonly providerRepo: Repository<PublicProviderEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  async upsert(providerId: string, dto: UpsertCapabilityDto, actorId: string): Promise<PublicProviderCapabilityEntity> {
    if (!(CAPABILITIES as readonly string[]).includes(dto.capability)) {
      throw new BadRequestException(`Unknown capability ${dto.capability}`);
    }
    const provider = await this.providerRepo.findOne({ where: { id: providerId } });
    if (!provider) throw new NotFoundException('Provider not found');

    const status = dto.status ?? 'PENDING';
    if (status === 'ACTIVE') {
      // Activating a capability requires an accountable approver and a reference.
      if (!dto.certificateRef && !dto.expiresAt) {
        throw new BadRequestException(
          'An ACTIVE capability needs a certificate reference or an expiry date as evidence',
        );
      }
    }

    const rows = await this.repo.manager.query(
      `INSERT INTO public_provider_capabilities
         (provider_id, capability, status, certificate_ref, issued_at, expires_at, verified_by, verified_at)
       VALUES ($1, $2, $3, $4,
               CASE WHEN $5::text IS NULL THEN NULL ELSE $5::timestamptz END,
               CASE WHEN $6::text IS NULL THEN NULL ELSE $6::timestamptz END,
               CASE WHEN $3 = 'ACTIVE' THEN $7::uuid ELSE NULL END,
               CASE WHEN $3 = 'ACTIVE' THEN now() ELSE NULL END)
       ON CONFLICT (provider_id, capability) DO UPDATE
         SET status = EXCLUDED.status,
             certificate_ref = COALESCE(EXCLUDED.certificate_ref, public_provider_capabilities.certificate_ref),
             issued_at = COALESCE(EXCLUDED.issued_at, public_provider_capabilities.issued_at),
             expires_at = COALESCE(EXCLUDED.expires_at, public_provider_capabilities.expires_at),
             verified_by = COALESCE(EXCLUDED.verified_by, public_provider_capabilities.verified_by),
             verified_at = COALESCE(EXCLUDED.verified_at, public_provider_capabilities.verified_at)
       RETURNING *`,
      [
        providerId,
        dto.capability,
        status,
        dto.certificateRef ?? null,
        dto.issuedAt ?? null,
        dto.expiresAt ?? null,
        actorId,
      ],
    );

    await this.audit.record('ADMIN', actorId, 'DISASTER_CAPABILITY_UPSERTED', 'public_provider', providerId, {
      capability: dto.capability,
      status,
      expiresAt: dto.expiresAt ?? null,
    });

    return rows[0];
  }

  async list(providerId: string): Promise<Array<PublicProviderCapabilityEntity & { expiringSoon: boolean }>> {
    const rows = await this.repo.find({ where: { provider_id: providerId } });
    const now = Date.now();
    const warnAt = now + CAPABILITY_EXPIRY_WARNING_DAYS * 86400000;
    return rows.map((row) => ({
      ...row,
      expiringSoon:
        !!row.expires_at &&
        row.status === 'ACTIVE' &&
        new Date(row.expires_at).getTime() <= warnAt,
    }));
  }

  async revoke(providerId: string, capability: string, reason: string, actorId: string): Promise<void> {
    const result = await this.repo.manager.query(
      `UPDATE public_provider_capabilities
          SET status = 'REVOKED', verified_by = $3, verified_at = now()
        WHERE provider_id = $1 AND capability = $2
        RETURNING id`,
      [providerId, capability, actorId],
    );
    if (!result?.length) throw new NotFoundException('Capability not found for this provider');

    await this.audit.record('ADMIN', actorId, 'DISASTER_CAPABILITY_REVOKED', 'public_provider', providerId, {
      capability,
      reason,
    });
  }

  /** Expired certificates must stop counting as evidence without manual work. */
  async expireSweep(): Promise<number> {
    const result = await this.repo.manager.query(
      `UPDATE public_provider_capabilities
          SET status = 'EXPIRED'
        WHERE status = 'ACTIVE'
          AND expires_at IS NOT NULL
          AND expires_at < now()
        RETURNING id`,
    );
    return Array.isArray(result) ? result.length : 0;
  }
}
