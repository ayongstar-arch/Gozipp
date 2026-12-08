import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  Inject,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import { createHash, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import Redis from 'ioredis';
import { hashPin, verifyPin } from '../common/pin-crypto';
import { enforceOtpRequestGuards, otpContextFrom } from '../common/otp-guard';
import { TenantRlsService } from './tenant-rls.service';
import { PublicAuditService } from './public-audit.service';
import { PublicOfferExpiryWorker } from './public-offer-expiry.worker';
import { PublicShuttleDispatchEngine } from './public-shuttle-dispatch.service';
import { PublicNetworkGateway } from './public-network.gateway';
import { haversineMeters } from './geo.util';
import {
  ProviderSetPinDto,
  ProviderLoginPinDto,
  ProviderRequestOtpDto,
  ProviderVerifyOtpDto,
  ProviderRefreshTokenDto,
  StartProviderShiftDto,
  ProviderLocationDto,
} from './r1-shuttle.dtos';

export interface ProviderContext {
  providerId: string;
  organizationId: string;
}

@Injectable()
export class ProviderPortalService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly jwtService: JwtService,
    private readonly rls: TenantRlsService,
    private readonly audit: PublicAuditService,
    private readonly expiryWorker: PublicOfferExpiryWorker,
    @Optional() @Inject('PUBLIC_PLATFORM_REDIS') private readonly redis?: Redis,
    @Optional() private readonly dispatchEngine?: PublicShuttleDispatchEngine,
    @Optional() private readonly gateway?: PublicNetworkGateway,
  ) {}

  private signProviderToken(provider: any) {
    return this.jwtService.sign(
      {
        sub: provider.id,
        role: 'PUBLIC_PROVIDER',
        orgId: provider.organization_id,
        tokenFamily: 'NETWORK_PROVIDER',
        jti: randomUUID(),
      },
      { expiresIn: '1h' },
    );
  }

  private async issueSessionTokens(provider: any) {
    const accessToken = this.signProviderToken(provider);
    const refreshJti = randomUUID();
    const refreshToken = this.jwtService.sign(
      {
        sub: provider.id,
        role: 'PUBLIC_PROVIDER',
        orgId: provider.organization_id,
        tokenFamily: 'NETWORK_PROVIDER_REFRESH',
        jti: refreshJti,
      },
      { expiresIn: '7d' },
    );
    if (this.redis) {
      try {
        await this.redis.set(
          `network:provider:refresh:${refreshJti}`,
          String(provider.id),
          'EX',
          604800,
        );
      } catch {}
    }
    return { accessToken, refreshToken };
  }

  private hashOtp(phone: string, secret: string): string {
    return createHash('sha256').update(`${secret}:${phone}`).digest('hex');
  }

  private async verifyAndConsumeProof(
    storeKey: string,
    attemptsKey: string,
    phone: string,
    secret: string,
    errLabel: string,
  ): Promise<void> {
    if (!this.redis) {
      throw new UnauthorizedException('Verification store unavailable');
    }
    const attempts = Number(await this.redis.incr(attemptsKey));
    if (attempts === 1) await this.redis.expire(attemptsKey, 300);
    if (attempts > 5) {
      await this.redis.del(storeKey);
      throw new UnauthorizedException(`${errLabel} attempts exceeded; please request a new code`);
    }

    const storedHash = await this.redis.get(storeKey);
    const candidateHash = this.hashOtp(phone, secret);
    if (
      !storedHash ||
      storedHash.length !== candidateHash.length ||
      !timingSafeEqual(Buffer.from(storedHash), Buffer.from(candidateHash))
    ) {
      throw new UnauthorizedException(`Invalid or expired ${errLabel}`);
    }

    await this.redis.del(storeKey);
    await this.redis.del(attemptsKey);
  }

  async setInitialPin(dto: ProviderSetPinDto) {
    if (!dto.otp && !dto.setupToken) {
      throw new UnauthorizedException('กรุณายืนยันตัวตนด้วย OTP หรือ Setup Token ก่อนตั้ง PIN แรก');
    }

    const rows = await this.dataSource.query(
      `SELECT p.*, o.status AS org_status
       FROM public_providers p
       LEFT JOIN public_organizations o ON o.id = p.organization_id
       WHERE p.phone = $1
       LIMIT 1`,
      [dto.phone],
    );
    const provider = rows?.[0];
    if (!provider || provider.status !== 'ACTIVE' || !provider.organization_id || provider.org_status !== 'ACTIVE') {
      throw new ForbiddenException('Active organization provider account not found');
    }
    if (provider.pin_hash) {
      throw new ConflictException('PIN is already configured; use login-pin instead');
    }

    if (dto.setupToken) {
      await this.verifyAndConsumeProof(
        `network:provider:setup:${dto.phone}`,
        `network:provider:setup_attempts:${dto.phone}`,
        dto.phone,
        dto.setupToken.trim(),
        'setup token',
      );
    } else if (dto.otp) {
      await this.verifyAndConsumeProof(
        `network:provider:otp:${dto.phone}`,
        `network:provider:otp_attempts:${dto.phone}`,
        dto.phone,
        dto.otp.trim(),
        'OTP',
      );
    }

    const pinHash = await hashPin(dto.pin);
    await this.dataSource.query(
      `UPDATE public_providers SET pin_hash = $2, updated_at = NOW() WHERE id = $1`,
      [provider.id, pinHash],
    );

    const { accessToken, refreshToken } = await this.issueSessionTokens(provider);
    await this.audit.record(
      'PROVIDER',
      provider.id,
      'NETWORK_PROVIDER_PIN_SET',
      'public_provider',
      provider.id,
      { organizationId: provider.organization_id },
    );
    return {
      accessToken,
      refreshToken,
      provider: {
        id: provider.id,
        displayName: provider.display_name,
        organizationId: provider.organization_id,
      },
    };
  }

  async loginWithPin(dto: ProviderLoginPinDto) {
    const lockKey = `network:provider:pin_lock:${dto.phone}`;
    const failKey = `network:provider:pin_fail:${dto.phone}`;
    if (this.redis) {
      const isLocked = await this.redis.get(lockKey).catch(() => null);
      if (isLocked) {
        throw new HttpException('บัญชีถูกล็อกชั่วคราว 15 นาทีเนื่องจากกรอก PIN ผิดเกินกำหนด', HttpStatus.TOO_MANY_REQUESTS);
      }
    }

    const rows = await this.dataSource.query(
      `SELECT p.*, o.status AS org_status
       FROM public_providers p
       LEFT JOIN public_organizations o ON o.id = p.organization_id
       WHERE p.phone = $1
       LIMIT 1`,
      [dto.phone],
    );
    const provider = rows?.[0];
    if (!provider || !provider.pin_hash) {
      throw new UnauthorizedException('Invalid provider credentials');
    }
    if (provider.status !== 'ACTIVE' || !provider.organization_id || provider.org_status !== 'ACTIVE') {
      throw new ForbiddenException('Provider or organization is not active');
    }

    const res = await verifyPin(provider.pin_hash, dto.pin);
    if (res === 'no') {
      if (this.redis) {
        try {
          const fails = Number(await this.redis.incr(failKey));
          if (fails === 1) await this.redis.expire(failKey, 900);
          if (fails >= 5) {
            await this.redis.set(lockKey, '1', 'EX', 900);
            await this.redis.del(failKey);
            throw new HttpException('บัญชีถูกล็อกชั่วคราว 15 นาทีเนื่องจากกรอก PIN ผิดเกินกำหนด', HttpStatus.TOO_MANY_REQUESTS);
          }
        } catch (err) {
          if (err instanceof HttpException) throw err;
        }
      }
      throw new UnauthorizedException('Invalid provider credentials');
    }
    if (this.redis) {
      await this.redis.del(failKey).catch(() => {});
    }

    const { accessToken, refreshToken } = await this.issueSessionTokens(provider);
    await this.audit.record(
      'PROVIDER',
      provider.id,
      'NETWORK_PROVIDER_LOGIN',
      'public_provider',
      provider.id,
      { organizationId: provider.organization_id },
    );
    return {
      accessToken,
      refreshToken,
      provider: {
        id: provider.id,
        displayName: provider.display_name,
        organizationId: provider.organization_id,
        currentStatus: provider.current_status,
      },
    };
  }

  async requestProviderOtp(dto: ProviderRequestOtpDto, req?: any) {
    const rows = await this.dataSource.query(
      `SELECT p.id, p.phone, p.status, p.organization_id, o.status AS org_status
       FROM public_providers p
       LEFT JOIN public_organizations o ON o.id = p.organization_id
       WHERE p.phone = $1
       LIMIT 1`,
      [dto.phone],
    );
    const provider = rows?.[0];
    if (!provider || provider.status !== 'ACTIVE' || !provider.organization_id || provider.org_status !== 'ACTIVE') {
      throw new ForbiddenException('Active organization provider account not found');
    }

    if (this.redis) {
      await enforceOtpRequestGuards(this.redis, otpContextFrom(req, dto));
    }

    const otp = String(randomInt(100000, 1000000));
    const hashed = this.hashOtp(dto.phone, otp);
    if (this.redis) {
      await this.redis.set(`network:provider:otp:${dto.phone}`, hashed, 'EX', 300);
      await this.redis.del(`network:provider:otp_attempts:${dto.phone}`);
    }

    await this.audit.record(
      'PROVIDER',
      provider.id,
      'NETWORK_PROVIDER_OTP_REQUESTED',
      'public_provider',
      provider.id,
      { organizationId: provider.organization_id },
    );

    return {
      sent: true,
      expiresInSeconds: 300,
      ...(process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
    };
  }

  async verifyProviderOtp(dto: ProviderVerifyOtpDto) {
    const rows = await this.dataSource.query(
      `SELECT p.*, o.status AS org_status
       FROM public_providers p
       LEFT JOIN public_organizations o ON o.id = p.organization_id
       WHERE p.phone = $1
       LIMIT 1`,
      [dto.phone],
    );
    const provider = rows?.[0];
    if (!provider || provider.status !== 'ACTIVE' || !provider.organization_id || provider.org_status !== 'ACTIVE') {
      throw new ForbiddenException('Provider or organization is not active');
    }

    await this.verifyAndConsumeProof(
      `network:provider:otp:${dto.phone}`,
      `network:provider:otp_attempts:${dto.phone}`,
      dto.phone,
      dto.otp,
      'OTP',
    );

    if (dto.newPin) {
      const pinHash = await hashPin(dto.newPin);
      await this.dataSource.query(
        `UPDATE public_providers SET pin_hash = $2, updated_at = NOW() WHERE id = $1`,
        [provider.id, pinHash],
      );
    }

    const { accessToken, refreshToken } = await this.issueSessionTokens(provider);
    await this.audit.record(
      'PROVIDER',
      provider.id,
      'NETWORK_PROVIDER_OTP_VERIFIED',
      'public_provider',
      provider.id,
      { organizationId: provider.organization_id, pinUpdated: Boolean(dto.newPin) },
    );

    return {
      accessToken,
      refreshToken,
      provider: {
        id: provider.id,
        displayName: provider.display_name,
        organizationId: provider.organization_id,
        currentStatus: provider.current_status,
      },
    };
  }

  async refreshProviderSession(dto: ProviderRefreshTokenDto) {
    let payload: any;
    try {
      payload = await this.jwtService.verifyAsync(dto.refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload?.tokenFamily !== 'NETWORK_PROVIDER_REFRESH' || !payload?.jti || !payload?.sub) {
      throw new UnauthorizedException('Invalid refresh token family');
    }

    if (this.redis) {
      const revoked = await this.redis.get(`revoked:jti:${payload.jti}`);
      const storedOwner = await this.redis.get(`network:provider:refresh:${payload.jti}`);
      if (revoked || storedOwner !== String(payload.sub)) {
        throw new UnauthorizedException('Refresh token has been revoked or superseded');
      }
      await this.redis.set(`revoked:jti:${payload.jti}`, '1', 'EX', 604800);
      await this.redis.del(`network:provider:refresh:${payload.jti}`);
    }

    const rows = await this.dataSource.query(
      `SELECT p.*, o.status AS org_status
       FROM public_providers p
       LEFT JOIN public_organizations o ON o.id = p.organization_id
       WHERE p.id = $1
       LIMIT 1`,
      [payload.sub],
    );
    const provider = rows?.[0];
    if (!provider || provider.status !== 'ACTIVE' || !provider.organization_id || provider.org_status !== 'ACTIVE') {
      throw new ForbiddenException('Provider or organization is not active');
    }

    const { accessToken, refreshToken } = await this.issueSessionTokens(provider);
    return {
      accessToken,
      refreshToken,
      provider: {
        id: provider.id,
        displayName: provider.display_name,
        organizationId: provider.organization_id,
        currentStatus: provider.current_status,
      },
    };
  }

  async registerPushToken(ctx: ProviderContext, token: string) {
    const clean = String(token || '').trim();
    if (clean.length < 20 || clean.length > 4096) {
      return { success: false };
    }
    if (this.redis) {
      const key = `network:provider:push_tokens:${ctx.providerId}`;
      await this.redis.sadd(key, clean);
      await this.redis.expire(key, 60 * 86400);
    }
    return { success: true };
  }

  async startShift(ctx: ProviderContext, dto: StartProviderShiftDto) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const openShifts = await mgr.query(
        `SELECT id FROM public_provider_shifts WHERE provider_id = $1 AND ended_at IS NULL LIMIT 1`,
        [ctx.providerId],
      );
      if (openShifts?.length) {
        throw new ConflictException('Provider already has an active shift');
      }

      if (dto.shiftMode === 'FIXED_ROUTE_RUN') {
        if (!dto.routeId) {
          throw new BadRequestException('routeId is required for FIXED_ROUTE_RUN shift');
        }
        const routeRows = await mgr.query(
          `SELECT id FROM public_shuttle_routes WHERE id = $1 AND is_active = TRUE LIMIT 1`,
          [dto.routeId],
        );
        if (!routeRows?.length) {
          throw new NotFoundException('Active shuttle route not found in organization');
        }
      }

      if (dto.vehicleId) {
        const vehRows = await mgr.query(
          `SELECT id, verification_status, insurance_expiry_date, is_active
           FROM public_vehicles
           WHERE id = $1 AND organization_id = $2
           LIMIT 1`,
          [dto.vehicleId, ctx.organizationId],
        );
        const vehicle = vehRows?.[0];
        if (!vehicle) {
          throw new NotFoundException('Vehicle not found in organization');
        }
        if (!vehicle.is_active || vehicle.verification_status !== 'VERIFIED') {
          throw new ForbiddenException('Vehicle is not verified and active');
        }
        if (vehicle.insurance_expiry_date) {
          const todayStartMs = new Date().setUTCHours(0, 0, 0, 0);
          if (new Date(vehicle.insurance_expiry_date).getTime() < todayStartMs) {
            throw new ForbiddenException('Vehicle insurance has expired');
          }
        }
      }

      const orgQuotaRows = await mgr.query(
        `SELECT max_active_vehicles FROM public_organizations WHERE id = $1 LIMIT 1`,
        [ctx.organizationId],
      );
      if (orgQuotaRows?.length) {
        const activeCountRows = await mgr.query(
          `SELECT COUNT(*)::int AS cnt FROM public_provider_shifts WHERE organization_id = $1 AND ended_at IS NULL`,
          [ctx.organizationId],
        );
        const cap = Number(orgQuotaRows[0].max_active_vehicles || 5);
        if (Number(activeCountRows?.[0]?.cnt || 0) >= cap) {
          throw new ForbiddenException(`Organization active shift vehicle quota (${cap}) reached`);
        }
      }

      const nextStatus = dto.shiftMode === 'FIXED_ROUTE_RUN' ? 'ON_ROUTE_RUN' : 'IDLE';
      const rows = await mgr.query(
        `INSERT INTO public_provider_shifts (organization_id, provider_id, route_id, shift_mode, vehicle_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [ctx.organizationId, ctx.providerId, dto.routeId || null, dto.shiftMode, dto.vehicleId || null],
      );
      await mgr.query(
        `UPDATE public_providers SET current_status = $2, updated_at = NOW() WHERE id = $1`,
        [ctx.providerId, nextStatus],
      );

      await this.audit.record(
        'PROVIDER',
        ctx.providerId,
        'NETWORK_PROVIDER_SHIFT_STARTED',
        'public_provider_shift',
        rows[0].id,
        { organizationId: ctx.organizationId, shiftMode: dto.shiftMode },
      );
      return rows[0];
    });
  }

  async endShift(ctx: ProviderContext) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const activeAssignments = await mgr.query(
        `SELECT id FROM public_provider_active_assignments WHERE provider_id = $1 LIMIT 1`,
        [ctx.providerId],
      );
      if (activeAssignments?.length) {
        throw new ConflictException('Cannot end shift while assigned to an active request');
      }

      const closed = await mgr.query(
        `UPDATE public_provider_shifts
         SET ended_at = NOW()
         WHERE provider_id = $1 AND ended_at IS NULL
         RETURNING *`,
        [ctx.providerId],
      );
      if (!closed?.length) {
        throw new NotFoundException('No active shift found');
      }

      await mgr.query(
        `UPDATE public_providers SET current_status = 'OFFLINE', updated_at = NOW() WHERE id = $1`,
        [ctx.providerId],
      );
      return closed[0];
    });
  }

  async updateLocation(ctx: ProviderContext, dto: ProviderLocationDto) {
    let activeReqId: string | null = null;
    await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      if (dto.routeId) {
        const ownedRoute = await mgr.query(
          `SELECT id FROM public_shuttle_routes WHERE id = $1 AND organization_id = $2 LIMIT 1`,
          [dto.routeId, ctx.organizationId],
        );
        if (!ownedRoute?.length) {
          throw new ForbiddenException('Route does not belong to your organization');
        }
      }
      await mgr.query(
        `UPDATE public_providers
         SET last_lat = $2, last_lng = $3, last_seen_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [ctx.providerId, dto.lat, dto.lng],
      );
      const activeRows = await mgr.query(
        `SELECT request_id FROM public_provider_active_assignments WHERE provider_id = $1 LIMIT 1`,
        [ctx.providerId],
      );
      activeReqId = activeRows?.[0]?.request_id || null;
    });

    const payloadObj = {
      providerId: ctx.providerId,
      lat: dto.lat,
      lng: dto.lng,
      heading: dto.heading ?? 0,
      updatedAt: Date.now(),
    };
    const payload = JSON.stringify(payloadObj);
    if (this.redis) {
      try {
        await this.redis.set(
          `network:org:${ctx.organizationId}:provider:${ctx.providerId}:geo`,
          payload,
          'EX',
          300,
        );
        if (dto.routeId) {
          await this.redis.hset(`network:route:${dto.routeId}:live`, ctx.providerId, payload);
          await this.redis.expire(`network:route:${dto.routeId}:live`, 300);
        }
      } catch {}
    }

    if (dto.routeId) {
      this.gateway?.emitShuttlePosition(dto.routeId, payloadObj);
    }
    if (activeReqId) {
      this.gateway?.emitProviderLocationForRequest(activeReqId, payloadObj);
    }

    return { ok: true, updatedAt: new Date().toISOString() };
  }

  async arriveAtStop(ctx: ProviderContext, shiftId: string, stopId: string, lat: number, lng: number) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const stopRows = await mgr.query(
        `SELECT id, route_id, geofence_radius_m, ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
         FROM public_shuttle_stops
         WHERE id = $1
         LIMIT 1`,
        [stopId],
      );
      const stop = stopRows?.[0];
      if (!stop) throw new NotFoundException('Shuttle stop not found in organization');

      const distM = haversineMeters(lat, lng, Number(stop.lat), Number(stop.lng));
      const maxRadius = Number(stop.geofence_radius_m || 60);
      if (distM > maxRadius) {
        throw new BadRequestException(`Stop geofence check failed (${Math.round(distM)}m > ${maxRadius}m)`);
      }

      const updated = await mgr.query(
        `UPDATE public_provider_shifts
         SET stops_visited_count = stops_visited_count + 1
         WHERE id = $1 AND provider_id = $2 AND ended_at IS NULL
         RETURNING *`,
        [shiftId, ctx.providerId],
      );
      if (!updated?.length) throw new NotFoundException('Active shift not found');

      // Mode A STOP_PICKUP auto-completion when shuttle passes stop geofence
      const completedPickups = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW()
         WHERE pickup_stop_id = $1
           AND organization_id = $2
           AND booking_mode = 'STOP_PICKUP'
           AND status IN ('DISPATCHING', 'REQUESTED')
         RETURNING id`,
        [stopId, ctx.organizationId],
      );

      const routeId = stop.route_id || updated[0].route_id;
      if (routeId) {
        this.gateway?.emitStopArrived(routeId, {
          shiftId,
          stopId,
          providerId: ctx.providerId,
          distanceM: Math.round(distM),
          completedStopPickups: (completedPickups || []).length,
          arrivedAt: new Date().toISOString(),
        });
      }

      return {
        shift: updated[0],
        distanceM: Math.round(distM),
        verified: true,
        completedStopPickups: (completedPickups || []).length,
      };
    });
  }

  async recordBoardings(ctx: ProviderContext, shiftId: string, deltaCount: number) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const updated = await mgr.query(
        `UPDATE public_provider_shifts
         SET boardings_count = boardings_count + $3
         WHERE id = $1 AND provider_id = $2 AND ended_at IS NULL
         RETURNING *`,
        [shiftId, ctx.providerId, deltaCount],
      );
      if (!updated?.length) throw new NotFoundException('Active shift not found');
      return updated[0];
    });
  }

  async acceptOffer(ctx: ProviderContext, offerId: string) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const offerRows = await mgr.query(
        `SELECT * FROM public_dispatch_offers WHERE id = $1 LIMIT 1`,
        [offerId],
      );
      const offer = offerRows?.[0];
      if (!offer || offer.provider_id !== ctx.providerId) {
        throw new NotFoundException('Dispatch offer not found for this provider');
      }
      if (offer.state !== 'OFFERED') {
        throw new ConflictException(`Offer is no longer pending (state: ${offer.state})`);
      }
      if (new Date(offer.expires_at).getTime() <= Date.now()) {
        await mgr.query(
          `UPDATE public_dispatch_offers SET state = 'EXPIRED', responded_at = NOW() WHERE id = $1 AND state = 'OFFERED'`,
          [offerId],
        );
        await this.expiryWorker.untrackOffer(offerId);
        throw new ConflictException('Offer expired before acceptance');
      }

      try {
        await mgr.query(
          `INSERT INTO public_provider_active_assignments (organization_id, provider_id, request_id, state)
           VALUES ($1, $2, $3, 'ASSIGNED')`,
          [ctx.organizationId, ctx.providerId, offer.request_id],
        );
      } catch (err: any) {
        throw new ConflictException('Provider or request already holds an active assignment lock');
      }

      await mgr.query(
        `UPDATE public_dispatch_offers SET state = 'ACCEPTED', responded_at = NOW() WHERE id = $1`,
        [offerId],
      );
      await mgr.query(
        `UPDATE public_dispatch_offers
         SET state = 'SUPERSEDED', responded_at = NOW()
         WHERE request_id = $1 AND id <> $2 AND state = 'OFFERED'`,
        [offer.request_id, offerId],
      );
      const shiftRows = await mgr.query(
        `SELECT vehicle_id FROM public_provider_shifts WHERE provider_id = $1 AND ended_at IS NULL LIMIT 1`,
        [ctx.providerId],
      );
      const shiftVehicleId = shiftRows?.[0]?.vehicle_id || null;

      await mgr.query(
        `UPDATE public_service_requests
         SET status = 'ASSIGNED', accepted_at = COALESCE(accepted_at, NOW()),
             assigned_vehicle_id = COALESCE($2, assigned_vehicle_id), updated_at = NOW()
         WHERE id = $1`,
        [offer.request_id, shiftVehicleId],
      );
      await mgr.query(
        `UPDATE public_providers SET current_status = 'BUSY', updated_at = NOW() WHERE id = $1`,
        [ctx.providerId],
      );

      await this.expiryWorker.untrackOffer(offerId);
      await this.audit.record(
        'PROVIDER',
        ctx.providerId,
        'NETWORK_OFFER_ACCEPTED',
        'public_dispatch_offer',
        offerId,
        { organizationId: ctx.organizationId, requestId: offer.request_id, vehicleId: shiftVehicleId },
      );

      this.gateway?.emitRequestStatus(offer.request_id, ctx.organizationId, ctx.providerId, {
        status: 'ASSIGNED',
        assignedProviderId: ctx.providerId,
        assignedVehicleId: shiftVehicleId,
      });

      return { accepted: true, offerId, requestId: offer.request_id };
    });
  }

  async rejectOffer(ctx: ProviderContext, offerId: string) {
    const rejected = await this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const updated = await mgr.query(
        `UPDATE public_dispatch_offers
         SET state = 'REJECTED', responded_at = NOW()
         WHERE id = $1 AND provider_id = $2 AND state = 'OFFERED'
         RETURNING *`,
        [offerId, ctx.providerId],
      );
      if (!updated?.length) {
        throw new NotFoundException('Pending dispatch offer not found');
      }
      await this.expiryWorker.untrackOffer(offerId);
      await this.audit.record(
        'PROVIDER',
        ctx.providerId,
        'NETWORK_OFFER_REJECTED',
        'public_dispatch_offer',
        offerId,
        { organizationId: ctx.organizationId, requestId: updated[0].request_id },
      );
      return updated[0];
    });

    const engine =
      this.dispatchEngine ||
      new PublicShuttleDispatchEngine(this.rls, this.audit, this.gateway, this.redis);
    const nextDispatch = await engine.dispatchNextCandidate(rejected.request_id, ctx.organizationId);
    return { ...rejected, nextDispatch };
  }

  async getCatalog(organizationId: string) {
    return this.rls.runInTenantTx(organizationId, async (mgr) => {
      const routes = await mgr.query(
        `SELECT id, code, name_th, route_mode, headway_mins
         FROM public_shuttle_routes
         WHERE is_active = TRUE AND organization_id = $1
         ORDER BY code ASC`,
        [organizationId],
      );
      const stops = await mgr.query(
        `SELECT id, route_id, stop_sequence, name_th, geofence_radius_m, is_accessible
         FROM public_shuttle_stops
         WHERE organization_id = $1
         ORDER BY stop_sequence ASC`,
        [organizationId],
      );
      const vehicles = await mgr.query(
        `SELECT id, plate, vehicle_type, seat_capacity, wheelchair_slots, verification_status, insurance_expiry_date
         FROM public_vehicles
         WHERE organization_id = $1 AND is_active = TRUE AND verification_status = 'VERIFIED'
         ORDER BY plate ASC`,
        [organizationId],
      );
      return { routes, stops, vehicles };
    });
  }

  async listPendingOffers(ctx: ProviderContext) {
    return this.rls.runInTenantTx(ctx.organizationId, (mgr) =>
      mgr.query(
        `SELECT o.id, o.request_id, o.round_no, o.distance_m, o.expires_at,
                r.booking_mode, r.pickup_lat, r.pickup_lng, r.passenger_count,
                r.mobility_aid_needed, r.need_description
         FROM public_dispatch_offers o
         JOIN public_service_requests r ON r.id = o.request_id
         WHERE o.provider_id = $1 AND o.state = 'OFFERED' AND o.expires_at > NOW()
         ORDER BY o.offered_at DESC
         LIMIT 10`,
        [ctx.providerId],
      ),
    );
  }

  async getActiveRequest(ctx: ProviderContext) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const rows = await mgr.query(
        `SELECT r.id, r.booking_mode, r.pickup_lat, r.pickup_lng, r.dropoff_lat, r.dropoff_lng,
                r.need_description, r.passenger_count, r.mobility_aid_needed, r.status,
                r.accepted_at, r.arrived_at, r.boarded_at, r.completed_at
         FROM public_provider_active_assignments a
         JOIN public_service_requests r ON r.id = a.request_id
         WHERE a.provider_id = $1
         LIMIT 1`,
        [ctx.providerId],
      );
      return rows?.[0] || null;
    });
  }

  private async loadAssignedRequestForUpdate(mgr: any, ctx: ProviderContext, requestId: string) {
    const rows = await mgr.query(
      `SELECT r.id, r.status, r.pickup_lat, r.pickup_lng, r.arrived_at
       FROM public_provider_active_assignments a
       JOIN public_service_requests r ON r.id = a.request_id
       WHERE a.provider_id = $1 AND a.request_id = $2
       LIMIT 1`,
      [ctx.providerId, requestId],
    );
    if (!rows?.length) {
      throw new NotFoundException('Active assignment not found for this request');
    }
    return rows[0];
  }

  async arriveAtPickup(ctx: ProviderContext, requestId: string, lat: number, lng: number) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const req = await this.loadAssignedRequestForUpdate(mgr, ctx, requestId);
      if (req.status !== 'ASSIGNED') {
        throw new ConflictException(`Cannot mark pickup arrival from status ${req.status}`);
      }
      if (req.pickup_lat == null || req.pickup_lng == null) {
        throw new BadRequestException('Pickup coordinates missing on request');
      }
      const distM = haversineMeters(lat, lng, Number(req.pickup_lat), Number(req.pickup_lng));
      if (distM > 100) {
        throw new BadRequestException(`Pickup geofence check failed (${Math.round(distM)}m > 100m)`);
      }
      const updated = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'ARRIVED_PICKUP', arrived_at = NOW(), arrival_verified = TRUE,
             arrival_distance_m = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId, Math.round(distM)],
      );
      await this.audit.record('PROVIDER', ctx.providerId, 'NETWORK_REQUEST_ARRIVED_PICKUP', 'public_service_request', requestId, {
        distanceM: Math.round(distM),
      });
      this.gateway?.emitRequestStatus(requestId, ctx.organizationId, ctx.providerId, {
        status: 'ARRIVED_PICKUP',
        arrivalDistanceM: Math.round(distM),
      });
      return updated[0];
    });
  }

  async boardPassenger(ctx: ProviderContext, requestId: string) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const req = await this.loadAssignedRequestForUpdate(mgr, ctx, requestId);
      if (req.status !== 'ARRIVED_PICKUP') {
        throw new ConflictException(`Cannot board citizen from status ${req.status}`);
      }
      const updated = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'ON_BOARD', boarded_at = NOW(), updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId],
      );
      await this.audit.record('PROVIDER', ctx.providerId, 'NETWORK_REQUEST_ON_BOARD', 'public_service_request', requestId, {});
      this.gateway?.emitRequestStatus(requestId, ctx.organizationId, ctx.providerId, {
        status: 'ON_BOARD',
      });
      return updated[0];
    });
  }

  async completeRequest(ctx: ProviderContext, requestId: string) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const req = await this.loadAssignedRequestForUpdate(mgr, ctx, requestId);
      if (req.status !== 'ON_BOARD') {
        throw new ConflictException(`Cannot complete shuttle ride from status ${req.status}`);
      }
      const updated = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId],
      );
      await mgr.query(
        `DELETE FROM public_provider_active_assignments WHERE provider_id = $1 AND request_id = $2`,
        [ctx.providerId, requestId],
      );
      await mgr.query(
        `UPDATE public_providers SET current_status = 'IDLE', updated_at = NOW() WHERE id = $1`,
        [ctx.providerId],
      );
      await this.audit.record('PROVIDER', ctx.providerId, 'NETWORK_REQUEST_COMPLETED', 'public_service_request', requestId, {
        organizationId: ctx.organizationId,
      });
      this.gateway?.emitRequestStatus(requestId, ctx.organizationId, ctx.providerId, {
        status: 'COMPLETED',
      });
      return updated[0];
    });
  }

  async markNoShow(ctx: ProviderContext, requestId: string) {
    return this.rls.runInTenantTx(ctx.organizationId, async (mgr) => {
      const req = await this.loadAssignedRequestForUpdate(mgr, ctx, requestId);
      if (req.status !== 'ARRIVED_PICKUP') {
        throw new ConflictException(`Cannot mark NO_SHOW from status ${req.status}`);
      }
      const arrivedMs = req.arrived_at ? new Date(req.arrived_at).getTime() : 0;
      if (!arrivedMs || Date.now() - arrivedMs < 5 * 60_000) {
        throw new ConflictException('กรุณารอผู้โดยสารครบ 5 นาทีก่อนกดไม่พบผู้โดยสาร (NO_SHOW)');
      }
      const updated = await mgr.query(
        `UPDATE public_service_requests
         SET status = 'NO_SHOW', updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [requestId],
      );
      await mgr.query(
        `DELETE FROM public_provider_active_assignments WHERE provider_id = $1 AND request_id = $2`,
        [ctx.providerId, requestId],
      );
      await mgr.query(
        `UPDATE public_providers SET current_status = 'IDLE', updated_at = NOW() WHERE id = $1`,
        [ctx.providerId],
      );
      await this.audit.record('PROVIDER', ctx.providerId, 'NETWORK_REQUEST_NO_SHOW', 'public_service_request', requestId, {
        organizationId: ctx.organizationId,
      });
      this.gateway?.emitRequestStatus(requestId, ctx.organizationId, ctx.providerId, {
        status: 'NO_SHOW',
      });
      return updated[0];
    });
  }
}
