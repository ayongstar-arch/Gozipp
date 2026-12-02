import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { PublicProviderEntity } from './entities/public-provider.entity';
import { PublicProviderVerificationEntity } from './entities/public-provider-verification.entity';
import { PublicServiceTypeEntity } from './entities/public-service-type.entity';
import { PublicAuditService } from './public-audit.service';

const TERMINAL = 'REVOKED';

/**
 * Provider lifecycle: APPLIED -> UNDER_REVIEW -> VERIFIED -> ACTIVE -> SUSPENDED -> REVOKED.
 * REVOKED is terminal. ACTIVE <-> SUSPENDED is reversible. Being a verified network member
 * does not by itself authorize any service domain (master prompt section 5) — activate()
 * grants domains one at a time, and only once every verification type that domain's service
 * catalog entries require has an APPROVED row for this provider.
 */
@Injectable()
export class ProviderVerificationService {
  constructor(
    @InjectRepository(PublicProviderEntity)
    private readonly providerRepo: Repository<PublicProviderEntity>,
    @InjectRepository(PublicProviderVerificationEntity)
    private readonly verificationRepo: Repository<PublicProviderVerificationEntity>,
    @InjectRepository(PublicServiceTypeEntity)
    private readonly serviceTypeRepo: Repository<PublicServiceTypeEntity>,
    private readonly audit: PublicAuditService,
  ) {}

  private async getProvider(id: string): Promise<PublicProviderEntity> {
    const provider = await this.providerRepo.findOne({ where: { id } });
    if (!provider) throw new NotFoundException('Provider not found');
    return provider;
  }

  async submit(providerId: string, verificationType: string, notes: string | undefined, actorId: string): Promise<PublicProviderVerificationEntity> {
    const provider = await this.getProvider(providerId);
    if (provider.status === TERMINAL) {
      throw new BadRequestException('This provider is revoked and cannot submit verifications');
    }
    if (!['APPLIED', 'UNDER_REVIEW', 'VERIFIED', 'ACTIVE', 'SUSPENDED'].includes(provider.status)) {
      throw new BadRequestException(`Unexpected provider status: ${provider.status}`);
    }
    const row = this.verificationRepo.create({
      provider_id: providerId,
      verification_type: verificationType,
      status: 'PENDING',
      notes: notes ?? null,
    });
    const saved = await this.verificationRepo.save(row);

    if (provider.status === 'APPLIED') {
      provider.status = 'UNDER_REVIEW';
      await this.providerRepo.save(provider);
    }
    await this.audit.record('PROVIDER', actorId, 'VERIFICATION_SUBMITTED', 'public_provider_verification', saved.id, {
      providerId,
      verificationType,
    });
    return saved;
  }

  async review(verificationId: string, decision: 'APPROVED' | 'REJECTED', notes: string | undefined, reviewedBy: string): Promise<PublicProviderVerificationEntity> {
    const row = await this.verificationRepo.findOne({ where: { id: verificationId } });
    if (!row) throw new NotFoundException('Verification not found');
    if (row.status !== 'PENDING') {
      throw new BadRequestException('This verification was already reviewed; submit a new one to re-request it');
    }
    row.status = decision;
    row.reviewed_by = reviewedBy;
    row.reviewed_at = new Date();
    if (notes) row.notes = notes;
    const saved = await this.verificationRepo.save(row);

    await this.audit.record('ADMIN', reviewedBy, `VERIFICATION_${decision}`, 'public_provider_verification', saved.id, {
      providerId: row.provider_id,
      verificationType: row.verification_type,
    });

    if (decision === 'APPROVED') {
      await this.maybePromoteToVerified(row.provider_id, reviewedBy);
    }
    return saved;
  }

  /**
   * A provider becomes VERIFIED once its IDENTITY check is APPROVED and no verification for
   * it is still PENDING. VERIFIED is a floor, not a grant of any service domain — see activate().
   */
  private async maybePromoteToVerified(providerId: string, actorId: string): Promise<void> {
    const provider = await this.getProvider(providerId);
    if (provider.status !== 'UNDER_REVIEW') return;

    const rows = await this.verificationRepo.find({ where: { provider_id: providerId } });
    const hasApprovedIdentity = rows.some((r) => r.verification_type === 'IDENTITY' && r.status === 'APPROVED');
    const hasPending = rows.some((r) => r.status === 'PENDING');
    if (hasApprovedIdentity && !hasPending) {
      provider.status = 'VERIFIED';
      await this.providerRepo.save(provider);
      await this.audit.record('SYSTEM', actorId, 'PROVIDER_VERIFIED', 'public_provider', providerId, {});
    }
  }

  /** Grants one or more service domains once every verification that domain's catalog entries require is approved. */
  async activate(providerId: string, requestedDomains: string[], actorId: string): Promise<PublicProviderEntity> {
    const provider = await this.getProvider(providerId);
    if (provider.status !== 'VERIFIED' && provider.status !== 'ACTIVE') {
      throw new BadRequestException(`Provider must be VERIFIED before activation (current status: ${provider.status})`);
    }
    if (!requestedDomains.length) {
      throw new BadRequestException('At least one service domain is required');
    }

    const serviceTypes = await this.serviceTypeRepo.find({ where: { domain: In(requestedDomains), is_active: true } });
    const approved = new Set(
      (await this.verificationRepo.find({ where: { provider_id: providerId, status: 'APPROVED' } })).map((r) => r.verification_type),
    );

    const missing: Record<string, string[]> = {};
    for (const domain of requestedDomains) {
      const requiredTypes = new Set<string>();
      for (const st of serviceTypes.filter((s) => s.domain === domain)) {
        for (const t of st.required_verification_types || []) requiredTypes.add(t);
      }
      const unmet = [...requiredTypes].filter((t) => !approved.has(t));
      if (unmet.length) missing[domain] = unmet;
    }
    if (Object.keys(missing).length) {
      throw new BadRequestException({
        message: 'Provider is missing required verifications for the requested domain(s)',
        missing,
      });
    }

    const merged = Array.from(new Set([...(provider.eligible_domains || []), ...requestedDomains]));
    provider.eligible_domains = merged;
    provider.status = 'ACTIVE';
    const saved = await this.providerRepo.save(provider);
    await this.audit.record('ADMIN', actorId, 'PROVIDER_ACTIVATED', 'public_provider', providerId, { domains: requestedDomains });
    return saved;
  }

  async suspend(providerId: string, reason: string | undefined, actorId: string): Promise<PublicProviderEntity> {
    const provider = await this.getProvider(providerId);
    if (!['ACTIVE', 'VERIFIED'].includes(provider.status)) {
      throw new BadRequestException(`Cannot suspend a provider with status ${provider.status}`);
    }
    provider.status = 'SUSPENDED';
    const saved = await this.providerRepo.save(provider);
    await this.audit.record('ADMIN', actorId, 'PROVIDER_SUSPENDED', 'public_provider', providerId, { reason });
    return saved;
  }

  async reactivate(providerId: string, actorId: string): Promise<PublicProviderEntity> {
    const provider = await this.getProvider(providerId);
    if (provider.status !== 'SUSPENDED') {
      throw new BadRequestException(`Cannot reactivate a provider with status ${provider.status}`);
    }
    provider.status = provider.eligible_domains?.length ? 'ACTIVE' : 'VERIFIED';
    const saved = await this.providerRepo.save(provider);
    await this.audit.record('ADMIN', actorId, 'PROVIDER_REACTIVATED', 'public_provider', providerId, {});
    return saved;
  }

  async revoke(providerId: string, reason: string | undefined, actorId: string): Promise<PublicProviderEntity> {
    const provider = await this.getProvider(providerId);
    if (provider.status === TERMINAL) {
      throw new BadRequestException('Provider is already revoked');
    }
    provider.status = TERMINAL;
    const saved = await this.providerRepo.save(provider);
    await this.audit.record('ADMIN', actorId, 'PROVIDER_REVOKED', 'public_provider', providerId, { reason });
    return saved;
  }

  async listVerifications(providerId: string): Promise<PublicProviderVerificationEntity[]> {
    await this.getProvider(providerId);
    return this.verificationRepo.find({ where: { provider_id: providerId }, order: { created_at: 'DESC' } });
  }
}
