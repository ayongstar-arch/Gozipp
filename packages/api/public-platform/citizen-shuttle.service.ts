import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Inject,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { TenantRlsService } from './tenant-rls.service';
import { PublicAuditService } from './public-audit.service';
import { PublicOfferExpiryWorker } from './public-offer-expiry.worker';
import { PublicShuttleDispatchEngine } from './public-shuttle-dispatch.service';
import { PublicNetworkGateway } from './public-network.gateway';
import { NETWORK_CONSENT_TYPES } from './network-tenant.guards';
import { ensureConsentTable } from '../common/consent';
import {
  CreateCitizenShuttleRequestDto,
  JoinOrganizationMembershipDto,
} from './r1-shuttle.dtos';
import { haversineMeters } from './geo.util';

const TERMINAL_STATUSES = new Set([
  'COMPLETED',
  'CANCELLED',
  'CANCELLED_BY_ORG',
  'CANCELLED_BY_CITIZEN',
  'NO_SHOW',
  'NO_PROVIDER_AVAILABLE',
  'UNFULFILLED',
]);

@Injectable()
export class CitizenShuttleService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
    private readonly expiryWorker: PublicOfferExpiryWorker,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly dispatchEngine?: PublicShuttleDispatchEngine,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  async discoverNearbyOrganizations(lat: number, lng: number) {
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      throw new BadRequestException('Invalid coordinates');
    }

    return this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT DISTINCT o.id, o.name, o.slug, o.primary_domain, o.access_mode,
                sa.id AS service_area_id, sa.name AS service_area_name
         FROM public_service_areas sa
         JOIN public_organizations o ON o.id = sa.organization_id
         WHERE sa.is_active = TRUE
           AND o.status = 'ACTIVE'
           AND (
             (sa.boundary IS NOT NULL AND ST_Covers(sa.boundary::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography))
             OR (sa.boundary IS NULL AND ST_DWithin(
               ST_SetSRID(ST_MakePoint(sa.center_lng, sa.center_lat), 4326)::geography,
               ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
               sa.radius_m
             ))
           )
         ORDER BY o.name ASC`,
        [lng, lat],
      ),
    );
  }

  private async assertOrgAccessForCitizen(orgId: string, passengerId: string) {
    const orgRows = await this.dataSource.query(
      `SELECT id, name, status, access_mode, max_daily_requests
       FROM public_organizations
       WHERE id = $1
       LIMIT 1`,
      [orgId],
    );
    const org = orgRows?.[0];
    if (!org || org.status !== 'ACTIVE') {
      throw new NotFoundException('Active partner organization not found');
    }

    if ((org.access_mode || 'MEMBERS_ONLY') === 'MEMBERS_ONLY') {
      // Read the citizen's phone outside the tenant transaction: the RLS role (M006) has
      // no grant on the commercial passengers table, by design.
      const phoneRows = await this.dataSource.query(`SELECT phone FROM passengers WHERE id = $1 LIMIT 1`, [passengerId]);
      const passengerPhone: string | null = phoneRows?.[0]?.phone || null;
      const members = await this.rls.runInTenantTx(orgId, async (mgr) => {
        const citizenRows = await mgr.query(
          `SELECT id FROM public_citizen_memberships
           WHERE passenger_id = $1 AND organization_id = $2 AND verification_status = 'APPROVED'
           LIMIT 1`,
          [passengerId, orgId],
        );
        if (citizenRows?.length) return citizenRows;

        return mgr.query(
          `SELECT m.id
           FROM public_organization_members m
           WHERE m.status = 'ACTIVE'
             AND m.organization_id = $2
             AND (m.linked_passenger_id = $1 OR ($3::text IS NOT NULL AND m.phone = $3::text))
           LIMIT 1`,
          [passengerId, orgId, passengerPhone],
        );
      });
      if (!members?.length) {
        throw new ForbiddenException({
          statusCode: 403,
          errorCode: 'NETWORK_TENANT_ACCESS_DENIED',
          message: 'คุณไม่ได้เป็นสมาชิกที่ได้รับการอนุมัติสำหรับรถรับส่งโครงการนี้',
        });
      }
    }

    return org;
  }

  async listMemberships(passengerId: string) {
    return this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT cm.id, cm.organization_id, o.name AS organization_name, cm.unit_or_household,
                cm.member_code, cm.verification_status, cm.approved_at, cm.created_at
         FROM public_citizen_memberships cm /* tenant-scope: passenger-owned, all orgs */
         JOIN public_organizations o ON o.id = cm.organization_id
         WHERE cm.passenger_id = $1
         ORDER BY cm.created_at DESC`,
        [passengerId],
      ),
    );
  }

  async joinMembership(passengerId: string, dto: JoinOrganizationMembershipDto) {
    if (dto.acceptMembershipConsent !== true) {
      throw new BadRequestException('กรุณายินยอมการแชร์ข้อมูลสมาชิกกับโครงการก่อนลงทะเบียน');
    }

    const orgRows = await this.dataSource.query(
      `SELECT id, name, status FROM public_organizations WHERE id = $1 LIMIT 1`,
      [dto.organizationId],
    );
    if (!orgRows?.length || orgRows[0].status !== 'ACTIVE') {
      throw new NotFoundException('Active partner organization not found');
    }

    const passengerRows = await this.dataSource.query(
      `SELECT phone FROM passengers WHERE id = $1 LIMIT 1`,
      [passengerId],
    );
    const phone = passengerRows?.[0]?.phone || passengerId.slice(0, 20);
    const queryFn = (sql: string, params?: any[]) => this.dataSource.query(sql, params);
    await ensureConsentTable(queryFn);
    await this.dataSource.query(
      `INSERT INTO user_consents (phone, user_type, consent_type, document_version, granted, source, verified_at)
       VALUES ($1, 'PASSENGER', $2, $3, TRUE, 'NETWORK_PORTAL', NOW())`,
      [phone, NETWORK_CONSENT_TYPES.ORG_MEMBERSHIP_SHARE, process.env.CONSENT_PRIVACY_VERSION || '2026-12-01'],
    );

    return this.rls.runInTenantTx(dto.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `INSERT INTO public_citizen_memberships
          (organization_id, passenger_id, unit_or_household, member_code, verification_status)
         VALUES ($1, $2, $3, $4, 'PENDING')
         ON CONFLICT (organization_id, passenger_id) DO UPDATE
           SET unit_or_household = EXCLUDED.unit_or_household,
               member_code = EXCLUDED.member_code,
               verification_status = 'PENDING',
               updated_at = NOW()
         RETURNING *`,
        [dto.organizationId, passengerId, dto.unitOrHousehold.trim(), dto.memberCode?.trim() || null],
      );

      await this.audit.record(
        'SYSTEM',
        passengerId,
        'NETWORK_MEMBERSHIP_JOIN_REQUESTED',
        'public_citizen_membership',
        rows[0].id,
        { organizationId: dto.organizationId },
      );
      return rows[0];
    });
  }

  async listOrgRoutes(orgId: string, passengerId: string) {
    await this.assertOrgAccessForCitizen(orgId, passengerId);

    return this.rls.runInTenantTx(orgId, async (mgr) => {
      const routes = await mgr.query(
        `SELECT id, organization_id, service_area_id, code, name_th, name_en, route_mode, headway_mins
         FROM public_shuttle_routes
         WHERE is_active = TRUE AND organization_id = $1
         ORDER BY code ASC`,
        [orgId],
      );
      const stops = await mgr.query(
        `SELECT id, route_id, stop_sequence, name_th, name_en, geofence_radius_m, is_accessible,
                ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
         FROM public_shuttle_stops
         WHERE organization_id = $1
         ORDER BY stop_sequence ASC`,
        [orgId],
      );

      return routes.map((r: any) => ({
        ...r,
        stops: stops.filter((s: any) => s.route_id === r.id),
      }));
    });
  }

  async getRouteLive(routeId: string, passengerId: string) {
    const routeRows = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT id, organization_id, code, name_th, headway_mins, is_active
         FROM public_shuttle_routes
         WHERE id = $1
         LIMIT 1`,
        [routeId],
      ),
    );
    const route = routeRows?.[0];
    if (!route || !route.is_active) {
      throw new NotFoundException('Active shuttle route not found');
    }

    await this.assertOrgAccessForCitizen(route.organization_id, passengerId);

    const stops = await this.rls.runInTenantTx(route.organization_id, (mgr) =>
      mgr.query(
        `SELECT id, stop_sequence, name_th, name_en, is_accessible,
                ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
         FROM public_shuttle_stops
         WHERE route_id = $1
         ORDER BY stop_sequence ASC`,
        [routeId],
      ),
    );

    const activeShuttles: Array<{ providerId: string; lat: number; lng: number; heading: number; updatedAt: number }> = [];
    if (this.redis) {
      try {
        const rawMap = await this.redis.hgetall(`network:route:${routeId}:live`);
        const now = Date.now();
        for (const [providerId, raw] of Object.entries(rawMap || {})) {
          try {
            const parsed = JSON.parse(raw);
            if (now - Number(parsed.updatedAt || 0) <= 300_000) {
              activeShuttles.push({
                providerId,
                lat: Number(parsed.lat),
                lng: Number(parsed.lng),
                heading: Number(parsed.heading || 0),
                updatedAt: Number(parsed.updatedAt),
              });
            }
          } catch {}
        }
      } catch {}
    }

    const nearestBus = activeShuttles[0];
    const stopEtas = stops.map((s: any) => {
      if (!nearestBus || s.lat == null || s.lng == null) {
        return { stopId: s.id, stopSequence: s.stop_sequence, nameTh: s.name_th, etaMins: null };
      }
      const distKm = haversineMeters(nearestBus.lat, nearestBus.lng, Number(s.lat), Number(s.lng)) / 1000;
      const etaMins = Math.max(1, Math.round((distKm / 18) * 60));
      return { stopId: s.id, stopSequence: s.stop_sequence, nameTh: s.name_th, etaMins };
    });

    return {
      route: {
        id: route.id,
        organizationId: route.organization_id,
        code: route.code,
        nameTh: route.name_th,
        headwayMins: route.headway_mins,
      },
      activeShuttles,
      stopEtas,
    };
  }

  async createShuttleRequest(
    passengerId: string,
    idempotencyKey: string | undefined,
    dto: CreateCitizenShuttleRequestDto,
  ) {
    if (!idempotencyKey || idempotencyKey.trim().length < 4) {
      throw new BadRequestException('Idempotency-Key header is required');
    }
    if (dto.acceptShuttleTerms === false) {
      throw new BadRequestException('กรุณายอมรับข้อตกลงการใช้บริการรถรับส่งก่อนเรียกรถ');
    }

    const cleanKey = idempotencyKey.trim().slice(0, 64);
    const org = await this.assertOrgAccessForCitizen(dto.organizationId, passengerId);

    const paxRows = await this.dataSource
      .query(`SELECT phone FROM passengers WHERE id = $1 LIMIT 1`, [passengerId])
      .catch(() => []);
    const requesterPhone = paxRows?.[0]?.phone || 'CITIZEN';

    if (dto.acceptShuttleTerms === true && paxRows?.[0]?.phone) {
      try {
        const queryFn = (sql: string, params?: any[]) => this.dataSource.query(sql, params);
        await ensureConsentTable(queryFn);
        await this.dataSource.query(
          `INSERT INTO user_consents (phone, user_type, consent_type, document_version, granted, source, verified_at)
           VALUES ($1, 'PASSENGER', $2, $3, TRUE, 'NETWORK_PORTAL', NOW())`,
          [
            paxRows[0].phone,
            NETWORK_CONSENT_TYPES.SHUTTLE_TERMS,
            process.env.CONSENT_TERMS_VERSION || '2026-12-01',
          ],
        );
      } catch {}
    }

    return this.rls.runInTenantTx(dto.organizationId, async (mgr) => {
      // Idempotency guard
      const existing = await mgr.query(
        `SELECT * FROM public_service_requests /* tenant-scope: passenger-owned idempotency key */
         WHERE passenger_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [passengerId, cleanKey],
      );
      if (existing?.length) {
        return {
          request: existing[0],
          idempotentReplay: true,
          funding: {
            sponsoredBy: org.name,
            citizenFeeThb: 0,
            citizenPointsCharged: 0,
          },
        };
      }

      // Daily tenant quota guard (R7)
      const countRows = await mgr.query(
        `SELECT COUNT(*)::int AS cnt
         FROM public_service_requests
         WHERE organization_id = $1 AND created_at >= DATE_TRUNC('day', NOW())`,
        [dto.organizationId],
      );
      const todayCount = Number(countRows?.[0]?.cnt || 0);
      if (todayCount >= Number(org.max_daily_requests || 250)) {
        throw new ForbiddenException('Organization daily shuttle quota reached');
      }

      // Verify pickup falls inside org active zone (PostGIS polygon or center+radius)
      const areaRows = await mgr.query(
        `SELECT id FROM public_service_areas
         WHERE is_active = TRUE
           AND (
             (boundary IS NOT NULL AND ST_Covers(boundary::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography))
             OR (boundary IS NULL AND ST_DWithin(
               ST_SetSRID(ST_MakePoint(center_lng, center_lat), 4326)::geography,
               ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
               radius_m
             ))
           )
         LIMIT 1`,
        [dto.pickupLng, dto.pickupLat],
      );
      if (!areaRows?.length) {
        throw new BadRequestException('Pickup location is outside the organization shuttle coverage zone');
      }

      const initialStatus = dto.bookingMode === 'SCHEDULED' ? 'SCHEDULED' : 'DISPATCHING';

      const inserted = await mgr.query(
        `INSERT INTO public_service_requests
          (domain, organization_id, passenger_id, requester_phone, booking_mode, route_id, pickup_stop_id,
           pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, need_description, passenger_count,
           mobility_aid_needed, scheduled_for, status, idempotency_key)
         VALUES ('COMMUNITY', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         RETURNING *`,
        [
          dto.organizationId,
          passengerId,
          requesterPhone,
          dto.bookingMode,
          dto.routeId || null,
          dto.pickupStopId || null,
          dto.pickupLat,
          dto.pickupLng,
          dto.dropoffLat ?? null,
          dto.dropoffLng ?? null,
          dto.needDescription || null,
          dto.passengerCount ?? 1,
          dto.mobilityAidNeeded ?? false,
          dto.scheduledFor ? new Date(dto.scheduledFor) : null,
          initialStatus,
          cleanKey,
        ],
      );
      const reqRow = inserted[0];

      let offerIssued: any = null;
      if (initialStatus === 'DISPATCHING' && dto.bookingMode === 'ON_DEMAND') {
        const engine =
          this.dispatchEngine ||
          new PublicShuttleDispatchEngine(this.rls, this.audit, this.gateway, this.redis);
        const dispatchRes = await engine.dispatchNextCandidate(reqRow.id, dto.organizationId, {
          manager: mgr,
          requestRow: {
            ...reqRow,
            organization_id: reqRow.organization_id || dto.organizationId,
            booking_mode: reqRow.booking_mode || dto.bookingMode,
            pickup_lat: reqRow.pickup_lat ?? dto.pickupLat,
            pickup_lng: reqRow.pickup_lng ?? dto.pickupLng,
            passenger_count: reqRow.passenger_count ?? dto.passengerCount ?? 1,
            mobility_aid_needed: reqRow.mobility_aid_needed ?? dto.mobilityAidNeeded ?? false,
          },
        });
        offerIssued = dispatchRes.offer || null;
      }

      await this.audit.record(
        'SYSTEM',
        passengerId,
        'NETWORK_CITIZEN_REQUEST_CREATED',
        'public_service_request',
        reqRow.id,
        { organizationId: dto.organizationId, bookingMode: dto.bookingMode, offerIssued: offerIssued?.id || null },
      );

      return {
        request: reqRow,
        offerIssued,
        funding: {
          sponsoredBy: org.name,
          citizenFeeThb: 0,
          citizenPointsCharged: 0,
        },
      };
    });
  }

  async getCitizenRequest(passengerId: string, requestId: string) {
    const rows = await this.rls.runWithDiscoveryRlsBypass((mgr) =>
      mgr.query(
        `SELECT r.*, a.provider_id AS assigned_provider_id
         FROM public_service_requests r
         LEFT JOIN public_provider_active_assignments a ON a.request_id = r.id
         WHERE r.id = $1 AND r.passenger_id = $2
         LIMIT 1`,
        [requestId, passengerId],
      ),
    );
    if (!rows?.length) {
      throw new NotFoundException('Shuttle request not found');
    }
    return rows[0];
  }

  async cancelCitizenRequest(passengerId: string, requestId: string, reason?: string) {
    const existing = await this.getCitizenRequest(passengerId, requestId);
    if (TERMINAL_STATUSES.has(existing.status)) {
      throw new BadRequestException(`Cannot cancel request in terminal status ${existing.status}`);
    }

    return this.rls.runInTenantTx(existing.organization_id, async (mgr) => {
      const updatedRows = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'CANCELLED', cancel_reason = $2, updated_at = NOW()
         WHERE id = $1 AND passenger_id = $3
         RETURNING *`,
        [requestId, reason || null, passengerId],
      );

      await mgr.query(
        `UPDATE public_dispatch_offers
         SET state = 'SUPERSEDED', responded_at = NOW()
         WHERE request_id = $1 AND state = 'OFFERED'`,
        [requestId],
      );

      const freed = await mgr.query(
        `DELETE FROM public_provider_active_assignments
         WHERE request_id = $1
         RETURNING provider_id`,
        [requestId],
      );
      if (freed?.length) {
        await mgr.query(
          `UPDATE public_providers SET current_status = 'IDLE', updated_at = NOW() WHERE id = $1`,
          [freed[0].provider_id],
        );
      }

      await this.audit.record(
        'SYSTEM',
        passengerId,
        'NETWORK_CITIZEN_REQUEST_CANCELLED',
        'public_service_request',
        requestId,
        { reason: reason || null },
      );

      this.gateway?.emitRequestStatus(
        requestId,
        existing.organization_id,
        freed?.[0]?.provider_id || null,
        { status: 'CANCELLED', reason: reason || null },
      );

      return updatedRows[0];
    });
  }
}
