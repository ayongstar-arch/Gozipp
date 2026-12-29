import { SESSION_COOKIES, sessionKind } from '../common/cookie.util';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import type { Server, Socket } from 'socket.io';
import { normalizeRole } from '../common/role-normalize';
import { OutboxService } from '../common/outbox.service';
import { PushService } from '../common/push.service';
import { TenantRlsService } from './tenant-rls.service';
import { corsOriginValidator } from '../common/cors.util';
import {
  isNetworkKillSwitchEnabled,
  NetworkTokenFamily,
  resolveNetworkTokenFamily,
} from './network-tenant.guards';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface NetworkSocketUser {
  id: string;
  role: string;
  family: NetworkTokenFamily;
  orgId: string | null;
}

function parseCookies(rawCookie?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawCookie) return out;
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

/**
 * Isolated Socket.IO namespace (/network) for GOZIPP Public (ADR-004).
 * Never joins or emits on commercial MOTO/TAXI rooms.
 */
@Injectable()
@WebSocketGateway({
  namespace: '/network',
  cors: { origin: corsOriginValidator, methods: ['GET', 'POST'], credentials: true },
})
export class PublicNetworkGateway implements OnGatewayConnection {
  private readonly logger = new Logger(PublicNetworkGateway.name);

  @WebSocketServer()
  server?: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly dataSource: DataSource,
    private readonly rls: TenantRlsService,
    @Optional() private readonly pushService?: PushService,
    @Optional() private readonly outboxService?: OutboxService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
  ) {}

  async handleConnection(client: Socket) {
    const user = await this.authenticateClient(client);
    if (!user) {
      client.disconnect(true);
    }
  }

  async authenticateClient(client: Socket): Promise<NetworkSocketUser | null> {
    if (!(await isNetworkKillSwitchEnabled(this.redis))) {
      client.emit('NETWORK_ERROR', { statusCode: 503, errorCode: 'NETWORK_DISABLED' });
      return null;
    }

    const cookies = parseCookies(client.handshake?.headers?.cookie);
    const authHeader = client.handshake?.headers?.authorization;
    const bearer = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : undefined;
    const token =
      (typeof client.handshake?.auth?.token === 'string' ? client.handshake.auth.token : undefined) ||
      bearer ||
      cookies.network_access_token ||
      cookies.network_provider_token ||
      cookies[SESSION_COOKIES[sessionKind(client.handshake)].access];

    if (!token) {
      client.emit('NETWORK_ERROR', { statusCode: 401, errorCode: 'MISSING_TOKEN' });
      return null;
    }

    let payload: any;
    try {
      payload = await this.jwtService.verifyAsync(token);
    } catch {
      client.emit('NETWORK_ERROR', { statusCode: 401, errorCode: 'INVALID_TOKEN' });
      return null;
    }

    if (payload?.jti && this.redis) {
      try {
        const revoked = await this.redis.get(`revoked:jti:${payload.jti}`);
        if (revoked) {
          client.emit('NETWORK_ERROR', { statusCode: 401, errorCode: 'TOKEN_REVOKED' });
          return null;
        }
      } catch {
        if (process.env.NODE_ENV === 'production') {
          client.emit('NETWORK_ERROR', { statusCode: 401, errorCode: 'REVOCATION_STORE_UNAVAILABLE' });
          return null;
        }
      }
    }

    const family = resolveNetworkTokenFamily(payload);
    if (family === 'DRIVER') {
      client.emit('NETWORK_ERROR', {
        statusCode: 403,
        errorCode: 'NETWORK_COMMERCIAL_DRIVER_FORBIDDEN',
      });
      return null;
    }
    if (family === 'UNKNOWN') {
      client.emit('NETWORK_ERROR', { statusCode: 403, errorCode: 'NETWORK_TOKEN_FAMILY_DENIED' });
      return null;
    }
    if (family === 'NETWORK_ORG_STAFF' && payload?.mfa !== true) {
      client.emit('NETWORK_ERROR', { statusCode: 403, errorCode: 'NETWORK_MFA_REQUIRED' });
      return null;
    }

    const user: NetworkSocketUser = {
      id: payload.sub,
      role: normalizeRole(payload.role),
      family,
      orgId: payload.orgId || null,
    };
    client.data = client.data || {};
    client.data.networkUser = user;

    if (family === 'NETWORK_PROVIDER') {
      await client.join(`network:provider:${user.id}`);
    } else if (family === 'NETWORK_ORG_STAFF' && user.orgId) {
      await client.join(`network:org:${user.orgId}`);
    }

    return user;
  }

  @SubscribeMessage('join_route')
  async handleJoinRoute(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { routeId?: string },
  ): Promise<{ joined: boolean; room?: string; errorCode?: string }> {
    const user: NetworkSocketUser | undefined = client.data?.networkUser;
    const routeId = body?.routeId;
    if (!user) return { joined: false, errorCode: 'UNAUTHORIZED' };
    if (!routeId || !UUID_RE.test(routeId)) return { joined: false, errorCode: 'INVALID_ROUTE_ID' };

    const routeRows = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT r.id, r.organization_id, r.is_active, o.access_mode, o.status AS org_status
         FROM public_shuttle_routes r
         JOIN public_organizations o ON o.id = r.organization_id
         WHERE r.id = $1
         LIMIT 1`,
        [routeId],
      ),
    );
    const route = routeRows?.[0];
    if (!route || !route.is_active || route.org_status !== 'ACTIVE') {
      return { joined: false, errorCode: 'ROUTE_NOT_FOUND' };
    }

    let allowed = false;
    if (user.family === 'NETWORK_ORG_STAFF' || user.family === 'NETWORK_PROVIDER') {
      allowed = user.orgId === route.organization_id;
    } else if (user.family === 'ADMIN') {
      allowed = true;
    } else if (user.family === 'PASSENGER') {
      if ((route.access_mode || 'MEMBERS_ONLY') === 'OPEN_IN_ZONE') {
        allowed = true;
      } else {
        const members = await this.rls.runInTenantTx(route.organization_id, (mgr) =>
          mgr.query(
            `SELECT id FROM public_citizen_memberships
             WHERE passenger_id = $1 AND verification_status = 'APPROVED'
             LIMIT 1`,
            [user.id],
          ),
        );
        allowed = Boolean(members?.length);
      }
    }

    if (!allowed) {
      return { joined: false, errorCode: 'NETWORK_TENANT_ACCESS_DENIED' };
    }

    const room = `network:route:${routeId}`;
    await client.join(room);
    return { joined: true, room };
  }

  @SubscribeMessage('join_request')
  async handleJoinRequest(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { requestId?: string },
  ): Promise<{ joined: boolean; room?: string; errorCode?: string }> {
    const user: NetworkSocketUser | undefined = client.data?.networkUser;
    const requestId = body?.requestId;
    if (!user) return { joined: false, errorCode: 'UNAUTHORIZED' };
    if (!requestId || !UUID_RE.test(requestId)) return { joined: false, errorCode: 'INVALID_REQUEST_ID' };

    const reqRows = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT r.id, r.organization_id, r.passenger_id, a.provider_id AS assigned_provider_id
         FROM public_service_requests r
         LEFT JOIN public_provider_active_assignments a ON a.request_id = r.id
         WHERE r.id = $1
         LIMIT 1`,
        [requestId],
      ),
    );
    const req = reqRows?.[0];
    if (!req) return { joined: false, errorCode: 'REQUEST_NOT_FOUND' };

    let allowed = false;
    if (user.family === 'PASSENGER') {
      allowed = req.passenger_id === user.id;
    } else if (user.family === 'NETWORK_PROVIDER') {
      allowed = req.assigned_provider_id === user.id;
    } else if (user.family === 'NETWORK_ORG_STAFF') {
      allowed = user.orgId === req.organization_id;
    } else if (user.family === 'ADMIN') {
      allowed = true;
    }

    if (!allowed) {
      return { joined: false, errorCode: 'NETWORK_TENANT_ACCESS_DENIED' };
    }

    const room = `network:request:${requestId}`;
    await client.join(room);
    return { joined: true, room };
  }

  emitShuttlePosition(routeId: string, payload: Record<string, any>): boolean {
    if (!this.server || !routeId) return false;
    this.server.to(`network:route:${routeId}`).emit('NETWORK_SHUTTLE_POSITION', payload);
    return true;
  }

  emitStopArrived(routeId: string, payload: Record<string, any>): boolean {
    if (!this.server || !routeId) return false;
    this.server.to(`network:route:${routeId}`).emit('NETWORK_STOP_ARRIVED', payload);
    return true;
  }

  async emitNewOffer(
    providerId: string,
    orgId: string,
    payload: { offerId: string; requestId: string; roundNo?: number; distanceM?: number; expiresAt?: any },
  ): Promise<void> {
    if (this.server) {
      this.server.to(`network:provider:${providerId}`).emit('NETWORK_OFFER_NEW', payload);
      this.server.to(`network:org:${orgId}`).emit('NETWORK_LIVE_SNAPSHOT_DELTA', {
        kind: 'OFFER_ISSUED',
        ...payload,
      });
    }

    if (this.outboxService) {
      try {
        await this.outboxService.recordEvent(
          'PUBLIC_DISPATCH_OFFER',
          payload.offerId,
          'NETWORK_OFFER_NEW',
          { providerId, organizationId: orgId, ...payload },
          payload.requestId,
        );
      } catch (err: any) {
        this.logger.debug(`Skipped outbox record for offer ${payload.offerId}: ${err?.message || err}`);
      }
    }

    if (this.pushService && typeof (this.pushService as any).notifyNetworkOffer === 'function') {
      try {
        await (this.pushService as any).notifyNetworkOffer(providerId, payload.requestId, payload);
      } catch {}
    } else if (this.pushService && typeof this.pushService.notifyJobOffer === 'function') {
      try {
        await this.pushService.notifyJobOffer(providerId, payload.requestId, 'COMMUNITY_SHUTTLE', 'Shuttle Pickup', 20);
      } catch {}
    }
  }

  emitOfferExpired(providerId: string, orgId: string, payload: Record<string, any>): boolean {
    if (!this.server) return false;
    this.server.to(`network:provider:${providerId}`).emit('NETWORK_OFFER_EXPIRED', payload);
    this.server.to(`network:org:${orgId}`).emit('NETWORK_LIVE_SNAPSHOT_DELTA', {
      kind: 'OFFER_EXPIRED',
      ...payload,
    });
    return true;
  }

  emitRequestStatus(
    requestId: string,
    orgId: string,
    providerId: string | null | undefined,
    payload: Record<string, any>,
  ): boolean {
    if (!this.server) return false;
    // Strip any accidental phone fields from citizen-facing request room broadcast
    const safePayload = { ...payload };
    delete safePayload.requester_phone;
    delete safePayload.providerPhone;

    this.server.to(`network:request:${requestId}`).emit('NETWORK_REQUEST_STATUS', {
      requestId,
      ...safePayload,
    });
    this.server.to(`network:org:${orgId}`).emit('NETWORK_LIVE_SNAPSHOT_DELTA', {
      kind: 'REQUEST_STATUS',
      requestId,
      status: safePayload.status,
    });
    if (
      providerId &&
      (safePayload.status === 'CANCELLED' || safePayload.status === 'CANCELLED_BY_ORG')
    ) {
      this.server.to(`network:provider:${providerId}`).emit('NETWORK_REQUEST_CANCELLED', {
        requestId,
        status: safePayload.status,
        reason: safePayload.reason || null,
      });
    }
    return true;
  }

  emitProviderLocationForRequest(requestId: string, payload: Record<string, any>): boolean {
    if (!this.server || !requestId) return false;
    this.server.to(`network:request:${requestId}`).emit('NETWORK_PROVIDER_LOCATION', {
      requestId,
      ...payload,
    });
    return true;
  }

  emitDispatchAlert(orgId: string, payload: Record<string, any>): boolean {
    if (!this.server || !orgId) return false;
    this.server.to(`network:org:${orgId}`).emit('NETWORK_DISPATCH_ALERT', payload);
    return true;
  }

  emitEmergencyDeskAlert(orgId: string, payload: Record<string, any>): boolean {
    if (!this.server || !orgId) return false;
    this.server.to(`network:org:${orgId}`).emit('NETWORK_EMERGENCY_DESK_ALERT', payload);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Hospital Wheelchair R1.0 Additive Realtime Emitters (/network namespace)
  // ---------------------------------------------------------------------------

  @SubscribeMessage('join_hospital_request')
  async handleJoinHospitalRequest(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { requestId?: string },
  ): Promise<{ joined: boolean; room?: string; errorCode?: string }> {
    const user: NetworkSocketUser | undefined = client.data?.networkUser;
    const requestId = body?.requestId;
    if (!user) return { joined: false, errorCode: 'UNAUTHORIZED' };
    if (!requestId || !UUID_RE.test(requestId)) return { joined: false, errorCode: 'INVALID_REQUEST_ID' };

    const rows = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT r.id, r.organization_id, s.provider_id AS assigned_provider_id
         FROM hospital_wheelchair_requests r
         LEFT JOIN hospital_staff_profiles s ON s.id = r.assigned_staff_id
         WHERE r.id = $1
         LIMIT 1`,
        [requestId],
      ),
    ).catch(() => []);
    const req = rows?.[0];
    if (!req) return { joined: false, errorCode: 'REQUEST_NOT_FOUND' };

    let allowed = false;
    if (user.family === 'NETWORK_PROVIDER') {
      allowed = req.assigned_provider_id === user.id && user.orgId === req.organization_id;
    } else if (user.family === 'NETWORK_ORG_STAFF') {
      allowed = user.orgId === req.organization_id;
    } else if (user.family === 'ADMIN') {
      allowed = true;
    }

    if (!allowed) {
      return { joined: false, errorCode: 'NETWORK_TENANT_ACCESS_DENIED' };
    }

    const room = `network:hospital:request:${requestId}`;
    await client.join(room);
    return { joined: true, room };
  }

  emitHospitalOffer(providerId: string, orgId: string, payload: Record<string, any>): boolean {
    if (!this.server) return false;
    if (providerId) {
      this.server.to(`network:provider:${providerId}`).emit('hospital.offer.received', payload);
    }
    if (orgId) {
      this.server.to(`network:org:${orgId}`).emit('hospital.request.updated', {
        kind: 'OFFER_SENT',
        ...payload,
      });
    }
    return true;
  }

  emitHospitalOfferExpired(providerId: string, orgId: string, payload: Record<string, any>): boolean {
    if (!this.server) return false;
    if (providerId) {
      this.server.to(`network:provider:${providerId}`).emit('hospital.offer.expired', payload);
    }
    if (orgId) {
      this.server.to(`network:org:${orgId}`).emit('hospital.request.updated', {
        kind: 'OFFER_EXPIRED',
        ...payload,
      });
    }
    return true;
  }

  emitHospitalRequestUpdated(
    orgId: string,
    requestId: string,
    providerId: string | null | undefined,
    payload: Record<string, any>,
  ): boolean {
    if (!this.server) return false;
    const safePayload = { ...payload };
    delete safePayload.patient_phone_enc;
    delete safePayload.patientPhone;
    delete safePayload.requester_phone;

    if (requestId) {
      this.server.to(`network:hospital:request:${requestId}`).emit('hospital.request.updated', {
        requestId,
        ...safePayload,
      });
    }
    if (providerId) {
      this.server.to(`network:provider:${providerId}`).emit('hospital.request.updated', {
        requestId,
        ...safePayload,
      });
    }
    if (orgId) {
      this.server.to(`network:org:${orgId}`).emit('hospital.request.updated', {
        requestId,
        ...safePayload,
      });
    }
    return true;
  }

  emitHospitalSupervisorAlert(orgId: string, payload: Record<string, any>): boolean {
    if (!this.server || !orgId) return false;
    this.server.to(`network:org:${orgId}`).emit('hospital.alert.supervisor', payload);
    return true;
  }

  emitHospitalStaffRevoked(providerId: string, orgId: string, payload: Record<string, any>): boolean {
    if (!this.server) return false;
    if (providerId) {
      this.server.to(`network:provider:${providerId}`).emit('hospital.staff.revoked', payload);
    }
    if (orgId) {
      this.server.to(`network:org:${orgId}`).emit('hospital.staff.revoked', {
        providerId,
        ...payload,
      });
    }
    return true;
  }
}
