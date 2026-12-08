import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
  ConflictException,
  Inject,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { createHash, randomBytes, randomUUID } from 'crypto';
import Redis from 'ioredis';
import { hashPin, verifyPin } from '../common/pin-crypto';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../common/totp';
import { PublicAuditService } from './public-audit.service';
import { TenantRlsService } from './tenant-rls.service';
import { NETWORK_PUBLIC_CONFIG_KEY } from './network-tenant.guards';
import { PublicNetworkGateway } from './public-network.gateway';
import {
  ProvisionOrgPortalMemberDto,
  CreateShuttleRouteDto,
  CreateShuttleStopDto,
  CreateOrgProviderDto,
  ReviewCitizenMembershipDto,
  CreateOrgVehicleDto,
  VerifyOrgVehicleDto,
  CreateOrgServiceAreaDto,
  UpdateOrgServiceAreaDto,
  ManualAssignRequestDto,
  OrgCancelRequestDto,
} from './r1-foundation.dtos';

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

export interface OrgActorContext {
  organizationId: string;
  actorId: string;
  actorRole: string;
}

@Injectable()
export class OrgPortalService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly jwtService: JwtService,
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  async setKillSwitch(enabled: boolean, actorId: string) {
    process.env.NETWORK_PUBLIC_ENABLED = enabled ? 'true' : 'false';
    if (this.redis) {
      try {
        await this.redis.set(NETWORK_PUBLIC_CONFIG_KEY, enabled ? 'true' : 'false');
      } catch {}
    }

    await this.audit.record(
      'ADMIN',
      actorId,
      'NETWORK_KILL_SWITCH_TOGGLED',
      'SYSTEM_FLAG',
      NETWORK_PUBLIC_CONFIG_KEY,
      { enabled },
    );

    return { networkPublicEnabled: enabled };
  }

  async provisionOrgAdmin(orgId: string, dto: ProvisionOrgPortalMemberDto, actorId: string) {
    const orgs = await this.dataSource.query(
      `SELECT id, name, slug FROM public_organizations WHERE id = $1 LIMIT 1`,
      [orgId],
    );
    if (!orgs?.length) {
      throw new NotFoundException('Organization not found');
    }

    const dup = await this.dataSource.query(
      `SELECT id FROM public_organization_members WHERE username = $1 LIMIT 1`,
      [dto.username],
    );
    if (dup?.length) {
      throw new ConflictException(`Username "${dto.username}" already exists`);
    }

    const passwordHash = await hashPin(dto.password);
    const totpSecret = generateTotpSecret();
    const orgRole = dto.orgRole || 'ORG_ADMIN';

    const rows = await this.dataSource.query(
      `INSERT INTO public_organization_members
        (organization_id, display_name, phone, role_in_org, username, password_hash, totp_secret_enc, mfa_enabled, org_role, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE, $4, 'ACTIVE')
       RETURNING id, organization_id, username, display_name, phone, org_role, mfa_enabled, status, created_at`,
      [orgId, dto.displayName, dto.phone, orgRole, dto.username, passwordHash, totpSecret],
    );
    const member = rows[0];

    await this.audit.record(
      'ADMIN',
      actorId,
      'NETWORK_ORG_PORTAL_MEMBER_PROVISIONED',
      'ORG_MEMBER',
      member.id,
      { organizationId: orgId, username: member.username, orgRole },
    );

    const issuerLabel = orgs[0].slug || orgs[0].name;
    return {
      member,
      mfaSetupRequired: true,
      otpauthUrl: otpauthUrl(`GOZIPP Public (${issuerLabel})`, member.username, totpSecret),
    };
  }

  async login(username: string, password: string) {
    const rows = await this.dataSource.query(
      `SELECT m.*, o.name AS org_name, o.slug AS org_slug, o.status AS org_status
       FROM public_organization_members m
       JOIN public_organizations o ON o.id = m.organization_id
       WHERE m.username = $1
       LIMIT 1`,
      [username],
    );
    const member = rows?.[0];
    if (!member || !member.password_hash) {
      throw new UnauthorizedException('Invalid organization credentials');
    }
    if (member.status !== 'ACTIVE' || member.org_status !== 'ACTIVE') {
      throw new ForbiddenException('Organization account is disabled or suspended');
    }
    if (member.locked_until && new Date(member.locked_until).getTime() > Date.now()) {
      throw new ForbiddenException('Account temporarily locked due to repeated failures');
    }

    const pinResult = await verifyPin(member.password_hash, password);
    if (pinResult === 'no') {
      const nextAttempts = (member.failed_attempts || 0) + 1;
      const lockUntil =
        nextAttempts >= MAX_FAILED_ATTEMPTS
          ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000)
          : null;
      await this.dataSource.query(
        `UPDATE public_organization_members SET failed_attempts = $2, locked_until = $3 WHERE id = $1`,
        [member.id, nextAttempts, lockUntil],
      );
      throw new UnauthorizedException('Invalid organization credentials');
    }

    if (member.mfa_enabled && member.totp_secret_enc) {
      const challengeToken = this.jwtService.sign(
        {
          sub: member.id,
          orgId: member.organization_id,
          purpose: 'ORG_MFA_VERIFY',
          tokenFamily: 'NETWORK_ORG_STAFF_CHALLENGE',
        },
        { expiresIn: '300s' },
      );
      return { mfaRequired: true, challengeToken };
    }

    let secret = member.totp_secret_enc;
    if (!secret) {
      secret = generateTotpSecret();
      await this.dataSource.query(
        `UPDATE public_organization_members SET totp_secret_enc = $2 WHERE id = $1`,
        [member.id, secret],
      );
    }

    const setupToken = this.jwtService.sign(
      {
        sub: member.id,
        orgId: member.organization_id,
        purpose: 'ORG_MFA_SETUP',
        tokenFamily: 'NETWORK_ORG_STAFF_CHALLENGE',
      },
      { expiresIn: '600s' },
    );

    return {
      mfaSetupRequired: true,
      setupToken,
      otpauthUrl: otpauthUrl(`GOZIPP Public (${member.org_slug || member.org_name})`, member.username, secret),
    };
  }

  async verifyOrActivateMfa(
    token: string,
    code: string,
    expectedPurpose: 'ORG_MFA_VERIFY' | 'ORG_MFA_SETUP',
  ) {
    let payload: any;
    try {
      payload = await this.jwtService.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('MFA token expired or invalid');
    }

    if (payload?.purpose !== expectedPurpose) {
      throw new ForbiddenException('Invalid MFA token purpose');
    }

    const rows = await this.dataSource.query(
      `SELECT m.*, o.status AS org_status
       FROM public_organization_members m
       JOIN public_organizations o ON o.id = m.organization_id
       WHERE m.id = $1 AND m.organization_id = $2
       LIMIT 1`,
      [payload.sub, payload.orgId],
    );
    const member = rows?.[0];
    if (!member || member.status !== 'ACTIVE' || member.org_status !== 'ACTIVE' || !member.totp_secret_enc) {
      throw new UnauthorizedException('Member account unavailable');
    }
    if (member.locked_until && new Date(member.locked_until).getTime() > Date.now()) {
      throw new HttpException('บัญชีถูกล็อกชั่วคราวเนื่องจากใส่รหัส OTP 2FA ผิดเกินกำหนด', HttpStatus.TOO_MANY_REQUESTS);
    }

    if (!verifyTotp(member.totp_secret_enc, code)) {
      const fails = Number(member.failed_attempts || 0) + 1;
      const lockedUntil = fails >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null;
      await this.dataSource.query(
        `UPDATE public_organization_members SET failed_attempts = $2, locked_until = $3 WHERE id = $1`,
        [member.id, fails, lockedUntil],
      ).catch(() => {});
      if (lockedUntil) {
        throw new HttpException('บัญชีถูกล็อกชั่วคราว 15 นาทีเนื่องจากใส่รหัส 2FA ผิดเกินกำหนด', HttpStatus.TOO_MANY_REQUESTS);
      }
      throw new UnauthorizedException('Invalid TOTP code');
    }

    await this.dataSource.query(
      `UPDATE public_organization_members
       SET mfa_enabled = TRUE, failed_attempts = 0, locked_until = NULL, last_login_at = NOW()
       WHERE id = $1`,
      [member.id],
    );

    const accessToken = this.jwtService.sign(
      {
        sub: member.id,
        role: member.org_role || 'ORG_VIEWER',
        orgId: member.organization_id,
        mfa: true,
        tokenFamily: 'NETWORK_ORG_STAFF',
        jti: randomUUID(),
      },
      { expiresIn: '1h' },
    );

    await this.audit.record(
      'ORG_MEMBER',
      member.id,
      expectedPurpose === 'ORG_MFA_SETUP' ? 'ORG_MFA_ACTIVATED' : 'ORG_LOGIN_MFA_VERIFIED',
      'ORG_MEMBER',
      member.id,
      { organizationId: member.organization_id },
    );

    return {
      accessToken,
      member: {
        id: member.id,
        username: member.username,
        role: member.org_role || 'ORG_VIEWER',
        organizationId: member.organization_id,
      },
    };
  }

  async listServiceAreas(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, (mgr) =>
      mgr.query(
        `SELECT id, organization_id, service_type_id, name, center_lat, center_lng, radius_m, is_active, created_at
         FROM public_service_areas
         ORDER BY created_at DESC`,
      ),
    );
  }

  async listRoutes(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, (mgr) =>
      mgr.query(
        `SELECT id, organization_id, service_area_id, code, name_th, name_en, route_mode, headway_mins, is_active, created_at
         FROM public_shuttle_routes
         WHERE organization_id = $1
         ORDER BY code ASC`,
        [organizationId],
      ),
    );
  }

  async createRoute(ctx: OrgActorContext, dto: CreateShuttleRouteDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const areaRows = await mgr.query(
        `SELECT id FROM public_service_areas WHERE id = $1 LIMIT 1`,
        [dto.serviceAreaId],
      );
      if (!areaRows?.length) {
        throw new NotFoundException('Service area not found in organization');
      }

      const rows = await mgr.query(
        `INSERT INTO public_shuttle_routes
          (organization_id, service_area_id, code, name_th, name_en, route_mode, headway_mins)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          ctx.organizationId,
          dto.serviceAreaId,
          dto.code.toUpperCase(),
          dto.nameTh,
          dto.nameEn || null,
          dto.routeMode || 'FIXED_LOOP',
          dto.headwayMins ?? 15,
        ],
      );

      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'NETWORK_SHUTTLE_ROUTE_CREATED',
        'SHUTTLE_ROUTE',
        rows[0].id,
        { organizationId: ctx.organizationId, code: rows[0].code },
      );
      return rows[0];
    });
  }

  async addStop(ctx: OrgActorContext, routeId: string, dto: CreateShuttleStopDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const routeRows = await mgr.query(
        `SELECT id FROM public_shuttle_routes WHERE id = $1 LIMIT 1`,
        [routeId],
      );
      if (!routeRows?.length) {
        throw new NotFoundException('Shuttle route not found in organization');
      }

      const rows = await mgr.query(
        `INSERT INTO public_shuttle_stops
          (organization_id, route_id, stop_sequence, name_th, name_en, location, geofence_radius_m, is_accessible)
         VALUES ($1, $2, $3, $4, $5, ST_SetSRID(ST_MakePoint($6, $7), 4326)::geography, $8, $9)
         RETURNING id, organization_id, route_id, stop_sequence, name_th, name_en, geofence_radius_m, is_accessible, created_at`,
        [
          ctx.organizationId,
          routeId,
          dto.stopSequence,
          dto.nameTh,
          dto.nameEn || null,
          dto.lng,
          dto.lat,
          dto.geofenceRadiusM ?? 60,
          dto.isAccessible ?? false,
        ],
      );
      return rows[0];
    });
  }

  async listProviders(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, (mgr) =>
      mgr.query(
        `SELECT id, category, display_name, phone, status, current_status, last_seen_at, created_at
         FROM public_providers
         WHERE organization_id = $1
         ORDER BY created_at DESC`,
        [organizationId],
      ),
    );
  }

  async createProvider(ctx: OrgActorContext, dto: CreateOrgProviderDto) {
    const dup = await this.dataSource.query(
      `SELECT id FROM public_providers WHERE phone = $1 LIMIT 1`,
      [dto.phone],
    );
    if (dup?.length) {
      throw new ConflictException(`Provider phone "${dto.phone}" already exists`);
    }

    const cleanPhone = dto.phone.trim();
    const rows = await this.dataSource.query(
      `INSERT INTO public_providers
        (category, organization_id, display_name, phone, status, eligible_domains, current_status)
       VALUES ($1, $2, $3, $4, 'ACTIVE', '["COMMUNITY","RESIDENCE"]'::jsonb, 'OFFLINE')
       RETURNING id, category, organization_id, display_name, phone, status, eligible_domains, created_at`,
      [dto.category || 'ORGANIZATION', ctx.organizationId, dto.displayName.trim(), cleanPhone],
    );

    let initialSetupToken: string | undefined;
    if (this.redis) {
      const token = randomBytes(16).toString('hex');
      const tokenHash = createHash('sha256').update(`${token}:${cleanPhone}`).digest('hex');
      try {
        await this.redis.set(`network:provider:setup:${cleanPhone}`, tokenHash, 'EX', 86400);
        initialSetupToken = token;
      } catch {}
    }

    await this.audit.record('ORG_MEMBER', ctx.actorId, 'NETWORK_ORG_PROVIDER_CREATED', 'public_provider', rows[0].id, {
      organizationId: ctx.organizationId,
    });
    return {
      ...rows[0],
      ...(initialSetupToken ? { initialSetupToken } : {}),
    };
  }

  async listMemberships(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, (mgr) =>
      mgr.query(
        `SELECT cm.id, cm.organization_id, cm.passenger_id, cm.unit_or_household,
                cm.member_code, cm.verification_status, cm.approved_at, cm.created_at
         FROM public_citizen_memberships cm
         WHERE cm.organization_id = $1
         ORDER BY cm.created_at DESC
         LIMIT 200`,
        [organizationId],
      ),
    );
  }

  async reviewMembership(ctx: OrgActorContext, membershipId: string, dto: ReviewCitizenMembershipDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `UPDATE public_citizen_memberships
         SET verification_status = $2, approved_by = $3, approved_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND organization_id = $4
         RETURNING *`,
        [membershipId, dto.decision, ctx.actorId, ctx.organizationId],
      );
      if (!rows?.length) {
        throw new NotFoundException('Membership request not found in organization');
      }
      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'NETWORK_CITIZEN_MEMBERSHIP_REVIEWED',
        'public_citizen_membership',
        membershipId,
        { organizationId: ctx.organizationId, decision: dto.decision },
      );
      return rows[0];
    });
  }

  private maskPhone(phone?: string | null): string | null {
    if (!phone) return null;
    if (phone.length < 7) return '***';
    return `${phone.slice(0, 3)}-XXX-${phone.slice(-4)}`;
  }

  async getLiveDispatch(organizationId: string, viewerRole: string) {
    const maskPii = viewerRole === 'ORG_VIEWER';
    return this.rls.runInTenantTx(organizationId, async (mgr) => {
      const activeShifts = await mgr.query(
        `SELECT s.id, s.provider_id, p.display_name, s.shift_mode, s.route_id,
                s.stops_visited_count, s.boardings_count, s.started_at
         FROM public_provider_shifts s
         JOIN public_providers p ON p.id = s.provider_id
         WHERE s.ended_at IS NULL AND s.organization_id = $1
         ORDER BY s.started_at DESC`,
        [organizationId],
      );
      const openRequests = await mgr.query(
        `SELECT id, booking_mode, requester_phone, passenger_count, mobility_aid_needed,
                status, scheduled_for, created_at
         FROM public_service_requests
         WHERE organization_id = $1
           AND status IN ('SCHEDULED', 'DISPATCHING', 'REQUESTED', 'ASSIGNED', 'ARRIVED_PICKUP', 'ON_BOARD', 'NO_PROVIDER_AVAILABLE')
         ORDER BY created_at DESC
         LIMIT 100`,
        [organizationId],
      );
      const recentEmergencyHandoffs = await mgr.query(
        `SELECT id, accuracy_m, resolved_address, handoff_target, org_alerted, created_at
         FROM public_emergency_handoff_logs
         WHERE organization_id = $1
         ORDER BY created_at DESC
         LIMIT 20`,
        [organizationId],
      );

      return {
        activeShifts,
        openRequests: openRequests.map((r: any) => ({
          ...r,
          requester_phone: maskPii ? this.maskPhone(r.requester_phone) : r.requester_phone,
        })),
        recentEmergencyHandoffs,
      };
    });
  }

  async getFundingUtilizationReport(organizationId: string, fromIso?: string, toIso?: string) {
    const fromDate = fromIso ? new Date(fromIso) : new Date(Date.now() - 30 * 86400_000);
    const toDate = toIso ? new Date(toIso) : new Date();

    return this.rls.runInTenantTx(organizationId, async (mgr) => {
      const reqStats = await mgr.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_requests,
           COUNT(*) FILTER (WHERE status IN ('CANCELLED', 'CANCELLED_BY_ORG', 'CANCELLED_BY_CITIZEN', 'UNFULFILLED', 'NO_SHOW', 'NO_PROVIDER_AVAILABLE'))::int AS cancelled_or_unfulfilled_requests,
           COALESCE(AVG(EXTRACT(EPOCH FROM (accepted_at - created_at))) FILTER (WHERE accepted_at IS NOT NULL), 0)::float AS avg_wait_seconds
         FROM public_service_requests
         WHERE created_at >= $1 AND created_at <= $2 AND organization_id = $3`,
        [fromDate, toDate, organizationId],
      );

      const shiftStats = await mgr.query(
        `SELECT
           COUNT(*)::int AS total_shifts,
           COALESCE(SUM(boardings_count), 0)::int AS total_shift_boardings,
           COALESCE(SUM(stops_visited_count), 0)::int AS total_stops_visited
         FROM public_provider_shifts
         WHERE started_at >= $1 AND started_at <= $2 AND organization_id = $3`,
        [fromDate, toDate, organizationId],
      );

      return {
        organizationId,
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        completedRequests: Number(reqStats?.[0]?.completed_requests || 0),
        cancelledOrUnfulfilledRequests: Number(reqStats?.[0]?.cancelled_or_unfulfilled_requests || 0),
        avgWaitSeconds: Math.round(Number(reqStats?.[0]?.avg_wait_seconds || 0)),
        totalShifts: Number(shiftStats?.[0]?.total_shifts || 0),
        totalShiftBoardings: Number(shiftStats?.[0]?.total_shift_boardings || 0),
        totalStopsVisited: Number(shiftStats?.[0]?.total_stops_visited || 0),
        citizenFeeModel: 'ZERO_THB_SPONSORED',
      };
    });
  }

  formatFundingReportCsv(report: Awaited<ReturnType<OrgPortalService['getFundingUtilizationReport']>>): string {
    const header = 'organization_id,from,to,completed_requests,cancelled_or_unfulfilled,avg_wait_seconds,total_shifts,total_shift_boardings,total_stops_visited,citizen_fee_model';
    const row = [
      report.organizationId,
      report.from,
      report.to,
      report.completedRequests,
      report.cancelledOrUnfulfilledRequests,
      report.avgWaitSeconds,
      report.totalShifts,
      report.totalShiftBoardings,
      report.totalStopsVisited,
      report.citizenFeeModel,
    ].join(',');
    return `${header}\n${row}\n`;
  }

  private toPolygonGeoJson(coords?: number[][]): string | null {
    if (!coords || coords.length === 0) return null;
    if (coords.length < 3) {
      throw new BadRequestException('Polygon requires at least 3 [lat, lng] vertices');
    }
    const ring = coords.map((pair) => {
      if (!Array.isArray(pair) || pair.length < 2) {
        throw new BadRequestException('Each polygon coordinate must be [lat, lng]');
      }
      const lat = Number(pair[0]);
      const lng = Number(pair[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new BadRequestException('Invalid polygon coordinate bounds');
      }
      return [lng, lat];
    });
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
    return JSON.stringify({ type: 'Polygon', coordinates: [ring] });
  }

  async createServiceArea(ctx: OrgActorContext, dto: CreateOrgServiceAreaDto) {
    const polyJson = this.toPolygonGeoJson(dto.polygonCoordinates);
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `INSERT INTO public_service_areas
          (organization_id, service_type_id, name, center_lat, center_lng, radius_m, boundary, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::text IS NOT NULL THEN ST_SetSRID(ST_GeomFromGeoJSON($7), 4326) ELSE NULL END, TRUE)
         RETURNING id, organization_id, service_type_id, name, center_lat, center_lng, radius_m, is_active, created_at`,
        [
          ctx.organizationId,
          dto.serviceTypeId || null,
          dto.name.trim(),
          dto.centerLat,
          dto.centerLng,
          dto.radiusM ?? 1500,
          polyJson,
        ],
      );
      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'NETWORK_SERVICE_AREA_CREATED',
        'public_service_area',
        rows[0].id,
        { organizationId: ctx.organizationId, hasPolygon: Boolean(polyJson) },
      );
      return rows[0];
    });
  }

  async updateServiceArea(ctx: OrgActorContext, areaId: string, dto: UpdateOrgServiceAreaDto) {
    const polyJson = dto.polygonCoordinates !== undefined ? this.toPolygonGeoJson(dto.polygonCoordinates) : undefined;
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const existing = await mgr.query(
        `SELECT id FROM public_service_areas WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [areaId, ctx.organizationId],
      );
      if (!existing?.length) throw new NotFoundException('Service area not found in organization');

      const rows = await mgr.query(
        `UPDATE public_service_areas
         SET name = COALESCE($2, name),
             radius_m = COALESCE($3, radius_m),
             is_active = COALESCE($4, is_active),
             boundary = CASE WHEN $5::text IS NOT NULL THEN ST_SetSRID(ST_GeomFromGeoJSON($5), 4326) ELSE boundary END
         WHERE id = $1 AND organization_id = $6
         RETURNING id, organization_id, name, center_lat, center_lng, radius_m, is_active, created_at`,
        [
          areaId,
          dto.name?.trim() || null,
          dto.radiusM ?? null,
          dto.isActive ?? null,
          polyJson ?? null,
          ctx.organizationId,
        ],
      );
      return rows[0];
    });
  }

  async listVehicles(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, (mgr) =>
      mgr.query(
        `SELECT id, organization_id, assigned_provider_id, plate, vehicle_type, seat_capacity,
                wheelchair_slots, verification_status, insurance_expiry_date, is_active, created_at
         FROM public_vehicles
         WHERE organization_id = $1
         ORDER BY created_at DESC`,
        [organizationId],
      ),
    );
  }

  async createVehicle(ctx: OrgActorContext, dto: CreateOrgVehicleDto) {
    const cleanPlate = dto.plate.trim().toUpperCase();
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const dup = await mgr.query(
        `SELECT id FROM public_vehicles WHERE organization_id = $1 AND plate = $2 LIMIT 1`,
        [ctx.organizationId, cleanPlate],
      );
      if (dup?.length) {
        throw new ConflictException(`Vehicle plate "${cleanPlate}" already exists in organization`);
      }

      const rows = await mgr.query(
        `INSERT INTO public_vehicles
          (organization_id, assigned_provider_id, plate, vehicle_type, seat_capacity, wheelchair_slots, insurance_expiry_date, verification_status, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', TRUE)
         RETURNING *`,
        [
          ctx.organizationId,
          dto.assignedProviderId || null,
          cleanPlate,
          dto.vehicleType || 'EV_GOLF_SHUTTLE',
          dto.seatCapacity ?? 4,
          dto.wheelchairSlots ?? 0,
          dto.insuranceExpiryDate || null,
        ],
      );

      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'NETWORK_ORG_VEHICLE_CREATED',
        'public_vehicle',
        rows[0].id,
        { organizationId: ctx.organizationId, plate: cleanPlate },
      );
      return rows[0];
    });
  }

  async verifyVehicle(ctx: OrgActorContext, vehicleId: string, dto: VerifyOrgVehicleDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const currentRows = await mgr.query(
        `SELECT id, verification_status, is_active FROM public_vehicles WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [vehicleId, ctx.organizationId],
      );
      const current = currentRows?.[0];
      if (!current) throw new NotFoundException('Vehicle not found in organization');

      if (dto.decision === 'VERIFIED' && current.verification_status !== 'VERIFIED') {
        const orgRows = await mgr.query(
          `SELECT max_active_vehicles FROM public_organizations WHERE id = $1 LIMIT 1`,
          [ctx.organizationId],
        );
        const cap = Number(orgRows?.[0]?.max_active_vehicles || 5);
        const countRows = await mgr.query(
          `SELECT COUNT(*)::int AS cnt FROM public_vehicles
           WHERE organization_id = $1 AND verification_status = 'VERIFIED' AND is_active = TRUE`,
          [ctx.organizationId],
        );
        if (Number(countRows?.[0]?.cnt || 0) >= cap) {
          throw new ForbiddenException(`Organization active verified vehicle quota (${cap}) reached`);
        }
      }

      const updated = await mgr.query(
        `UPDATE public_vehicles
         SET verification_status = $2,
             insurance_expiry_date = COALESCE($3, insurance_expiry_date),
             is_active = $4,
             updated_at = NOW()
         WHERE id = $1 AND organization_id = $5
         RETURNING *`,
        [
          vehicleId,
          dto.decision,
          dto.insuranceExpiryDate || null,
          dto.decision === 'VERIFIED',
          ctx.organizationId,
        ],
      );

      if (dto.docType && dto.fileUrl) {
        await mgr.query(
          `INSERT INTO public_vehicle_documents
            (organization_id, vehicle_id, doc_type, file_url, expiry_date, status)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            ctx.organizationId,
            vehicleId,
            dto.docType.trim(),
            dto.fileUrl.trim(),
            dto.insuranceExpiryDate || null,
            dto.decision === 'VERIFIED' ? 'VERIFIED' : 'REJECTED',
          ],
        );
      }

      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'NETWORK_ORG_VEHICLE_VERIFIED',
        'public_vehicle',
        vehicleId,
        { organizationId: ctx.organizationId, decision: dto.decision },
      );
      return updated[0];
    });
  }

  async manualAssignRequest(ctx: OrgActorContext, requestId: string, dto: ManualAssignRequestDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const reqRows = await mgr.query(
        `SELECT * FROM public_service_requests WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [requestId, ctx.organizationId],
      );
      const reqRow = reqRows?.[0];
      if (!reqRow) throw new NotFoundException('Shuttle request not found in organization');
      if (['COMPLETED', 'CANCELLED', 'CANCELLED_BY_ORG', 'NO_SHOW'].includes(reqRow.status)) {
        throw new ConflictException(`Cannot manually assign request in status ${reqRow.status}`);
      }

      const provRows = await mgr.query(
        `SELECT id, status, current_status FROM public_providers
         WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [dto.providerId, ctx.organizationId],
      );
      const provider = provRows?.[0];
      if (!provider || provider.status !== 'ACTIVE') {
        throw new NotFoundException('Active provider not found in organization');
      }
      if (provider.current_status === 'BUSY') {
        throw new ConflictException('Selected provider is currently BUSY on another assignment');
      }

      try {
        await mgr.query(
          `INSERT INTO public_provider_active_assignments (organization_id, provider_id, request_id, state)
           VALUES ($1, $2, $3, 'ASSIGNED')`,
          [ctx.organizationId, dto.providerId, requestId],
        );
      } catch {
        throw new ConflictException('Provider or request already holds an active assignment lock');
      }

      await mgr.query(
        `UPDATE public_dispatch_offers
         SET state = 'SUPERSEDED', responded_at = NOW()
         WHERE request_id = $1 AND state = 'OFFERED'`,
        [requestId],
      );
      const updatedReq = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'ASSIGNED',
             accepted_at = COALESCE(accepted_at, NOW()),
             assigned_vehicle_id = COALESCE($2, assigned_vehicle_id),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId, dto.vehicleId || null],
      );
      await mgr.query(
        `UPDATE public_providers SET current_status = 'BUSY', updated_at = NOW() WHERE id = $1`,
        [dto.providerId],
      );

      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'NETWORK_ORG_MANUAL_ASSIGN',
        'public_service_request',
        requestId,
        { organizationId: ctx.organizationId, providerId: dto.providerId, vehicleId: dto.vehicleId || null },
      );

      this.gateway?.emitRequestStatus(requestId, ctx.organizationId, dto.providerId, {
        status: 'ASSIGNED',
        assignedProviderId: dto.providerId,
        manualAssign: true,
      });

      return updatedReq[0];
    });
  }

  async cancelRequestByOrg(ctx: OrgActorContext, requestId: string, dto: OrgCancelRequestDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const reqRows = await mgr.query(
        `SELECT * FROM public_service_requests WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [requestId, ctx.organizationId],
      );
      const reqRow = reqRows?.[0];
      if (!reqRow) throw new NotFoundException('Shuttle request not found in organization');
      if (['COMPLETED', 'CANCELLED', 'CANCELLED_BY_ORG', 'NO_SHOW'].includes(reqRow.status)) {
        throw new ConflictException(`Request is already in terminal status ${reqRow.status}`);
      }

      const updated = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'CANCELLED_BY_ORG', cancel_reason = $2, updated_at = NOW()
         WHERE id = $1 AND organization_id = $3
         RETURNING *`,
        [requestId, dto.reason || null, ctx.organizationId],
      );
      await mgr.query(
        `UPDATE public_dispatch_offers
         SET state = 'SUPERSEDED', responded_at = NOW()
         WHERE request_id = $1 AND state = 'OFFERED'`,
        [requestId],
      );
      const freed = await mgr.query(
        `DELETE FROM public_provider_active_assignments WHERE request_id = $1 RETURNING provider_id`,
        [requestId],
      );
      const freedProviderId = freed?.[0]?.provider_id || null;
      if (freedProviderId) {
        await mgr.query(
          `UPDATE public_providers SET current_status = 'IDLE', updated_at = NOW() WHERE id = $1`,
          [freedProviderId],
        );
      }

      await this.audit.record(
        'ORG_MEMBER',
        ctx.actorId,
        'NETWORK_ORG_REQUEST_CANCELLED',
        'public_service_request',
        requestId,
        { organizationId: ctx.organizationId, reason: dto.reason || null, freedProviderId },
      );

      this.gateway?.emitRequestStatus(requestId, ctx.organizationId, freedProviderId, {
        status: 'CANCELLED_BY_ORG',
        reason: dto.reason || null,
      });

      return updated[0];
    });
  }

  async listAuditLogs(organizationId: string, cursorIso?: string, rawLimit?: number) {
    const limit = Math.min(100, Math.max(1, Number(rawLimit || 50)));
    return this.rls.runInTenantTx(organizationId, async (mgr) => {
      const rows = cursorIso
        ? await mgr.query(
            `SELECT id, actor_type, actor_id, actor_role, action, entity_type, entity_id, metadata, created_at
             FROM public_audit_logs
             WHERE organization_id = $1 AND created_at < $2
             ORDER BY created_at DESC
             LIMIT $3`,
            [organizationId, new Date(cursorIso), limit + 1],
          )
        : await mgr.query(
            `SELECT id, actor_type, actor_id, actor_role, action, entity_type, entity_id, metadata, created_at
             FROM public_audit_logs
             WHERE organization_id = $1
             ORDER BY created_at DESC
             LIMIT $2`,
            [organizationId, limit + 1],
          );

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? items[items.length - 1]?.created_at || null : null;
      return { items, nextCursor };
    });
  }
}
