import { Injectable, Logger, InternalServerErrorException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, FindOptionsWhere, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { appendFileSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { createHmac } from 'crypto';
import { AuditLogEntity } from '../entities/audit-log.entity';
import { alertSecurityEvent } from './ops-alert';

/**
 * Typed admin action constants for consistent audit trail.
 * Use these as the `action` field when logging admin events.
 */
export const AdminAction = {
  DRIVER_APPROVED: 'DRIVER_APPROVED',
  DRIVER_REJECTED: 'DRIVER_REJECTED',
  DRIVER_SUSPENDED: 'DRIVER_SUSPENDED',
  DRIVER_UPDATED: 'DRIVER_UPDATED',
  QUEUE_OVERRIDE: 'QUEUE_OVERRIDE',
  POINT_ADJUSTMENT: 'POINT_ADJUSTMENT',
  CONFIG_CHANGED: 'CONFIG_CHANGED',
  DAILY_CLOSE: 'DAILY_CLOSE',
  ROLE_CHANGED: 'ROLE_CHANGED',
  WALLET_ADJUSTMENT: 'WALLET_ADJUSTMENT',
  PIN_RECOVERY_ISSUED: 'PIN_RECOVERY_ISSUED',
  PRICING_APPROVED: 'PRICING_APPROVED',
  SECURITY_ALERT: 'SECURITY_ALERT',
  SHARE_EVENT: 'SHARE_EVENT',
} as const;

const HIGH_RISK_SIEM_ACTIONS = new Set([
  'TOKEN_REUSE_DETECTED',
  'DRIVER_SUSPENDED',
  'ROLE_CHANGED',
  'WALLET_ADJUSTMENT',
  'POINT_ADJUSTMENT',
  'PIN_RECOVERY_ISSUED',
  'PRICING_APPROVED',
  'SECURITY_ALERT',
]);

const SIEM_SENSITIVE_KEY_RE = /^(password|currentpassword|newpassword|pin|currentpin|newpin|otp|secret|totpsecret|token|accesstoken|refreshtoken|challengetoken|setuptoken|ticket)$/i;

function sanitizeSiemValue(val: any): any {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.map(sanitizeSiemValue);
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = SIEM_SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : sanitizeSiemValue(v);
    }
    return out;
  }
  return val;
}

export type AdminActionType = typeof AdminAction[keyof typeof AdminAction];

export interface AuditLogFilters {
  action?: string;
  actorId?: string;
  resourceType?: string;
  startDate?: string; // ISO date string
  endDate?: string;   // ISO date string
  page?: number;
  limit?: number;
}

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    @InjectRepository(AuditLogEntity)
    private auditRepo: Repository<AuditLogEntity>,
  ) {}

  /**
   * General-purpose audit log entry (existing method — preserved).
   * `failClosed: true` aborts the caller when the trail cannot be written
   * (used for security-critical ops); otherwise the entry is preserved to a
   * local fallback file so nothing is ever silently lost.
   */
  async log(data: {
    actorId?: string;
    actorRole?: string;
    action: string;
    resourceType?: string;
    resourceId?: string;
    metadata?: Record<string, any>;
    ipAddress?: string;
  }, opts: { failClosed?: boolean } = {}) {
    try {
      const entry = this.auditRepo.create(data);
      await this.auditRepo.save(entry);

      this.logger.log(`Audit Log: ${data.action} - ${data.actorId || 'System'}`);
      alertSecurityEvent(data);
      if (HIGH_RISK_SIEM_ACTIONS.has(data.action) || data.metadata?.severity === 'CRITICAL' || data.metadata?.severity === 'HIGH') {
        void this.dispatchSecurityAlert(data);
      }
    } catch (err) {
      this.preserveFallback(data, err);
      if (opts.failClosed) {
        throw new InternalServerErrorException('Audit trail unavailable — operation aborted');
      }
    }
  }

  /**
   * Structured admin action logger.
   * Use this for all admin-panel actions that require an audit trail.
   * Append-only — entries are never updated or deleted.
   */
  async logAdminAction(params: {
    actorId: string;
    actorRole: string;
    action: AdminActionType | string;
    resourceType: string;
    resourceId: string;
    metadata?: Record<string, any>;
    ipAddress?: string;
  }): Promise<void> {
    try {
      const entry = this.auditRepo.create({
        actorId: params.actorId,
        actorRole: params.actorRole,
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        metadata: params.metadata || {},
        ipAddress: params.ipAddress || null,
      });
      await this.auditRepo.save(entry);

      this.logger.log(
        `Admin Action: ${params.action} by ${params.actorId} (${params.actorRole}) on ${params.resourceType}:${params.resourceId}`,
      );
      alertSecurityEvent(params);
      if (HIGH_RISK_SIEM_ACTIONS.has(params.action)) {
        void this.dispatchSecurityAlert(params);
      }
    } catch (err) {
      // Never throw from audit logging — it must not break the main operation
      this.preserveFallback(
        {
          actorId: params.actorId,
          actorRole: params.actorRole,
          action: params.action,
          resourceType: params.resourceType,
          resourceId: params.resourceId,
          metadata: params.metadata || {},
          ipAddress: params.ipAddress || null,
        },
        err,
      );
    }
  }

  /**
   * Fallback sink: DB failures must never silently drop audit events.
   * Appends JSONL locally (ops should ship this file to SIEM) and logs loudly.
   */
  private preserveFallback(data: object, err: any) {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...data }) + '\n';
    try {
      const dir = join(process.cwd(), 'logs');
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'audit-fallback.log'), line);
    } catch (fileErr) {
      this.logger.error('Audit fallback file write failed', fileErr);
    }
    this.logger.error('Audit DB write failed — event preserved to logs/audit-fallback.log', err);
  }

  /**
   * Non-blocking SIEM / Security Webhook dispatcher for high-severity events.
   * Signs payloads with HMAC-SHA256 when SECURITY_ALERT_HMAC_SECRET is configured.
   */
  async dispatchSecurityAlert(event: {
    actorId?: string;
    actorRole?: string;
    action: string;
    resourceType?: string;
    resourceId?: string;
    metadata?: Record<string, any>;
    ipAddress?: string | null;
  }): Promise<boolean> {
    const webhookUrl = process.env.SECURITY_ALERT_WEBHOOK_URL?.trim();
    if (!webhookUrl || typeof fetch !== 'function') return false;

    const payload = JSON.stringify({
      source: 'gozipp-api',
      timestamp: new Date().toISOString(),
      action: event.action,
      actorId: event.actorId || 'system',
      actorRole: event.actorRole || 'UNKNOWN',
      resourceType: event.resourceType || null,
      resourceId: event.resourceId || null,
      ipAddress: event.ipAddress || null,
      metadata: sanitizeSiemValue(event.metadata || {}),
    });

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const hmacSecret = process.env.SECURITY_ALERT_HMAC_SECRET?.trim();
    if (hmacSecret) {
      headers['X-Gozipp-Signature'] = `sha256=${createHmac('sha256', hmacSecret).update(payload).digest('hex')}`;
    }

    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: payload,
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(3000) : undefined,
      });
      return res.ok;
    } catch (err: any) {
      this.logger.warn(`SIEM security webhook dispatch failed: ${err?.message || 'unknown error'}`);
      return false;
    }
  }

  /**
   * Paginated audit log query with multi-field filtering.
   * Append-only guarantee: this method only reads — no updates or deletes.
   */
  async getAuditLogs(filters: AuditLogFilters = {}): Promise<{
    logs: AuditLogEntity[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = filters.page && filters.page > 0 ? filters.page : 1;
    const limit = filters.limit && filters.limit > 0 ? Math.min(filters.limit, 100) : 20;
    const skip = (page - 1) * limit;

    const where: FindOptionsWhere<AuditLogEntity> = {};

    if (filters.action) {
      where.action = filters.action;
    }
    if (filters.actorId) {
      where.actorId = filters.actorId;
    }
    if (filters.resourceType) {
      where.resourceType = filters.resourceType;
    }

    // Date range filtering
    if (filters.startDate && filters.endDate) {
      where.createdAt = Between(new Date(filters.startDate), new Date(filters.endDate));
    } else if (filters.startDate) {
      where.createdAt = MoreThanOrEqual(new Date(filters.startDate));
    } else if (filters.endDate) {
      where.createdAt = LessThanOrEqual(new Date(filters.endDate));
    }

    const [logs, total] = await this.auditRepo.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip,
      take: limit,
    });

    return {
      logs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}

