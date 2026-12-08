import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicAuditLogEntity } from './entities/public-audit-log.entity';

export type AuditActorType = 'ADMIN' | 'ORG_MEMBER' | 'PROVIDER' | 'SYSTEM';

/**
 * Append-only audit trail for GOZIPP Public. Every Foundation module write calls this;
 * never throws (an audit failure must not block the business operation), and never
 * updates or deletes a row once written.
 */
@Injectable()
export class PublicAuditService {
  constructor(
    @InjectRepository(PublicAuditLogEntity)
    private readonly repo: Repository<PublicAuditLogEntity>,
  ) {}

  async record(
    actorType: AuditActorType,
    actorId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    metadata?: Record<string, any>,
  ): Promise<void> {
    try {
      await this.repo.insert({
        actor_type: actorType,
        actor_id: actorId,
        organization_id: metadata?.organizationId || null,
        actor_role: metadata?.actorRole || actorType,
        action,
        entity_type: entityType,
        entity_id: entityId,
        metadata: metadata ?? null,
      });
    } catch {
      // Audit logging must never block the operation it is recording.
    }
  }

  async listForEntity(entityType: string, entityId: string, limit = 100): Promise<PublicAuditLogEntity[]> {
    return this.repo.find({
      where: { entity_type: entityType, entity_id: entityId },
      order: { created_at: 'DESC' },
      take: Math.min(limit, 500),
    });
  }

  async listRecent(limit = 100): Promise<PublicAuditLogEntity[]> {
    return this.repo.find({ order: { created_at: 'DESC' }, take: Math.min(limit, 500) });
  }
}
