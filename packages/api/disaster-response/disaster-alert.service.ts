import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PublicAuditService } from '../public-platform/public-audit.service';
import { PublicDisasterAlertEntity } from './entities/public-disaster-alert.entity';
import { CreateAlertDto } from './disaster-response.dtos';
import { ALERT_CATEGORIES, ALERT_STATUSES } from './disaster-response.constants';
import { alertGovernanceProblem } from './disaster-policy';
import { DisasterNotifyService } from './disaster-notify.service';

/**
 * Disaster news and community alerts (DAR §10).
 *
 * Alerts are a separate object from assistance requests: publishing news is
 * never a side effect of someone asking for help, and an unverified field note
 * can never be presented as an authority announcement (enforced here and by
 * chk_alert_authority_source in the database).
 */
@Injectable()
export class DisasterAlertService {
  constructor(
    @InjectRepository(PublicDisasterAlertEntity)
    private readonly repo: Repository<PublicDisasterAlertEntity>,
    private readonly audit: PublicAuditService,
    private readonly notify: DisasterNotifyService,
  ) {}

  async create(dto: CreateAlertDto, actorId: string): Promise<PublicDisasterAlertEntity> {
    if (!(ALERT_CATEGORIES as readonly string[]).includes(dto.category)) {
      throw new BadRequestException(`Unknown alert category ${dto.category}`);
    }

    const row = await this.repo.save(
      this.repo.create({
        category: dto.category,
        title: dto.title,
        body: dto.body,
        source_name: dto.sourceName ?? null,
        source_url: dto.sourceUrl ?? null,
        publisher_id: actorId ?? null,
        publisher_kind: dto.publisherKind,
        confidence: dto.confidence,
        status: 'DRAFT',
        organization_id: dto.organizationId ?? null,
        is_public: dto.isPublic ?? true,
        expires_at: dto.expiresAt ? new Date(dto.expiresAt) : null,
        review_due_at: dto.reviewDueAt ? new Date(dto.reviewDueAt) : null,
      }),
    );

    await this.audit.record('ORG_MEMBER', actorId, 'DISASTER_ALERT_DRAFTED', 'public_disaster_alert', row.id, {
      category: dto.category,
      confidence: dto.confidence,
      publisherKind: dto.publisherKind,
    });

    return row;
  }

  async publish(alertId: string, actorId: string): Promise<PublicDisasterAlertEntity> {
    const alert = await this.repo.findOne({ where: { id: alertId } });
    if (!alert) throw new NotFoundException('Alert not found');
    if (alert.status !== 'DRAFT') {
      throw new BadRequestException(`Only a DRAFT alert can be published (current: ${alert.status})`);
    }

    const problem = alertGovernanceProblem({
      publisherKind: alert.publisher_kind,
      sourceName: alert.source_name,
      confidence: alert.confidence,
      expiresAt: alert.expires_at,
      reviewDueAt: alert.review_due_at,
    });
    if (problem) throw new BadRequestException(problem);

    alert.status = 'PUBLISHED';
    alert.published_at = new Date();
    const saved = await this.repo.save(alert);

    await this.audit.record('ORG_MEMBER', actorId, 'DISASTER_ALERT_PUBLISHED', 'public_disaster_alert', alertId, {
      category: alert.category,
      confidence: alert.confidence,
      organizationId: alert.organization_id,
    });
    await this.notify.alertPublished({
      id: alertId,
      category: alert.category,
      title: alert.title,
      confidence: alert.confidence,
    });

    return saved;
  }

  async retract(alertId: string, actorId: string): Promise<PublicDisasterAlertEntity> {
    const alert = await this.repo.findOne({ where: { id: alertId } });
    if (!alert) throw new NotFoundException('Alert not found');
    if (!(ALERT_STATUSES as readonly string[]).includes(alert.status) || alert.status === 'RETRACTED') {
      throw new BadRequestException(`Cannot retract an alert in status ${alert.status}`);
    }

    alert.status = 'RETRACTED';
    alert.retracted_by = actorId ?? null;
    alert.retracted_at = new Date();
    const saved = await this.repo.save(alert);

    await this.audit.record('ORG_MEMBER', actorId, 'DISASTER_ALERT_RETRACTED', 'public_disaster_alert', alertId, {});
    await this.notify.alertRetracted({ id: alertId });
    return saved;
  }

  /** Public feed: published, public, not expired. Never includes internal notes. */
  async listPublic(category?: string, limit = 50): Promise<Array<{
    id: string;
    category: string;
    title: string;
    body: string;
    sourceName: string | null;
    sourceUrl: string | null;
    confidence: string;
    publishedAt: Date | null;
    expiresAt: Date | null;
  }>> {
    const qb = this.repo
      .createQueryBuilder('a')
      .where(`a.status = 'PUBLISHED'`)
      .andWhere('a.is_public = TRUE')
      .andWhere('(a.expires_at IS NULL OR a.expires_at > now())');

    if (category) qb.andWhere('a.category = :category', { category });

    const rows = await qb.orderBy('a.published_at', 'DESC').take(Math.min(limit, 200)).getMany();

    return rows.map((row) => ({
      id: row.id,
      category: row.category,
      title: row.title,
      body: row.body,
      sourceName: row.source_name,
      sourceUrl: row.source_url,
      confidence: row.confidence,
      publishedAt: row.published_at,
      expiresAt: row.expires_at,
    }));
  }

  async listForAdmin(status?: string): Promise<PublicDisasterAlertEntity[]> {
    const qb = this.repo.createQueryBuilder('a');
    if (status) qb.andWhere('a.status = :status', { status });
    return qb.orderBy('a.created_at', 'DESC').take(200).getMany();
  }

  /** Alerts stop appearing once expired; the retention worker flips the status. */
  async expireSweep(): Promise<number> {
    const rows = await this.repo.manager.query(
      `UPDATE public_disaster_alerts
          SET status = 'EXPIRED'
        WHERE status = 'PUBLISHED' AND expires_at IS NOT NULL AND expires_at < now()
        RETURNING id`,
    );
    return Array.isArray(rows) ? rows.length : 0;
  }
}
