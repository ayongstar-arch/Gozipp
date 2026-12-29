import { SESSION_COOKIES, sessionKind } from './common/cookie.util';
import {
  WebSocketGateway, WebSocketServer, SubscribeMessage,
  MessageBody, ConnectedSocket, OnGatewayConnection, OnGatewayDisconnect
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, UnauthorizedException, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DriverService } from './driver.service';
import { PassengerService } from './passenger.service';
import { ChatService } from './chat.service';
import { SosService } from './sos.service';
import { TripActionDto } from './dtos';
import { FairQueueService } from './fair-queue.service';
import { TaxiMatchingService } from './taxi-matching.service';
import { RouteDeviationService } from './route-deviation.service';
import { assertDriverMayWork } from './common/driver-eligibility';
import { normalizeRole } from './common/role-normalize';
import { corsOriginValidator } from './common/cors.util';
import Redis from 'ioredis';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** ride:requested has several publishers: the plain id, the id as JSON, or an object with tripId. */
export function tripIdFromMessage(raw: string): string | null {
  let value: any = raw;
  try { value = JSON.parse(raw); } catch {}
  const id = typeof value === 'object' && value ? value.tripId ?? value.id : value;
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

@WebSocketGateway({
  cors: {
    origin: corsOriginValidator,
    methods: ['GET', 'POST'],
    credentials: true,
  },
})
export class AppGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy {
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(AppGateway.name);

  // Map: socketId → { userId, role }
  private connectedUsers = new Map<string, { userId: string; role: string }>();
  private readonly redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
  private readonly subscriber = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

  constructor(
    private readonly driverService: DriverService,
    private readonly passengerService: PassengerService,
    private readonly chatService: ChatService,
    private readonly sosService: SosService,
    private readonly jwtService: JwtService,
    private readonly fairQueueService: FairQueueService,
    private readonly routeDeviationService: RouteDeviationService,
    @Optional()
    private readonly taxiMatchingService?: TaxiMatchingService,
  ) { }

  async onModuleInit() {
    await this.subscriber.subscribe('ride:requested', 'ride:scheduled', 'ride:accepted', 'ride:driver-arriving', 'ride:trip-completed', 'ride:trip-cancelled', 'admin:trip:intervention', 'admin:broadcast');
    this.subscriber.on('message', (channel, data) => {
      if (channel === 'ride:requested') {
        const tripId = tripIdFromMessage(data);
        if (tripId) void this.offerTripToNextDriver(tripId);
        else this.logger.error('ride:requested without a usable trip id');
      } else if (channel === 'ride:scheduled') {
        try {
          const payload = JSON.parse(data);
          if (payload.preferredDriverId) {
            this.server.to(`user:${payload.preferredDriverId}`).emit('RIDE_SCHEDULED', payload);
          }
          this.server.to('admin').emit('ADMIN_TRIP_UPDATED', payload);
        } catch {}
      } else if (channel === 'ride:accepted') {
        // Passenger push: notify that driver accepted the trip
        try {
          const evt = JSON.parse(data);
          this.server.to('admin').emit('ADMIN_TRIP_UPDATED', evt);
          if (evt.passengerId) {
            // Also notify passenger via push (will be handled by subscriber below)
            this.server.to(`user:${evt.passengerId}`).emit('TRIP_ACCEPT', {
              tripId: evt.tripId,
              driver: evt.driver,
            });
          }
        } catch {}
      } else if (channel === 'ride:driver-arriving') {
        // Passenger push: driver is arriving
        try {
          const evt = JSON.parse(data);
          if (evt.passengerId) {
            this.server.to(`user:${evt.passengerId}`).emit('DRIVER_ARRIVING', {
              tripId: evt.tripId,
            });
          }
        } catch {}
      } else if (channel === 'ride:trip-completed') {
        // Passenger push: trip completed
        try {
          const evt = JSON.parse(data);
          if (evt.passengerId) {
            this.server.to(`user:${evt.passengerId}`).emit('TRIP_COMPLETED', {
              tripId: evt.tripId,
            });
          }
        } catch {}
      } else if (channel === 'ride:trip-cancelled') {
        // Passenger push: trip cancelled
        try {
          const evt = JSON.parse(data);
          if (evt.passengerId) {
            this.server.to(`user:${evt.passengerId}`).emit('TRIP_CANCELLED', {
              tripId: evt.tripId,
            });
          }
        } catch {}
      } else if (channel === 'admin:trip:intervention') {
        try {
          const evt = JSON.parse(data);
          this.server.to('admin').emit('ADMIN_TRIP_UPDATED', evt);
          if (evt.tripId) {
            this.server.to(`trip:${evt.tripId}`).emit('TRIP_STATUS_UPDATE', evt);
          }
          if (evt.type === 'TRIP_CANCELLED') {
            if (evt.passengerId) this.server.to(`user:${evt.passengerId}`).emit('TRIP_CANCELLED', evt);
            if (evt.driverId) this.server.to(`user:${evt.driverId}`).emit('TRIP_CANCELLED', evt);
            if (evt.previousDriverId) this.server.to(`user:${evt.previousDriverId}`).emit('TRIP_CANCELLED', evt);
          } else if (evt.type === 'TRIP_COMPLETED') {
            if (evt.passengerId) this.server.to(`user:${evt.passengerId}`).emit('TRIP_COMPLETED', evt);
            if (evt.driverId) this.server.to(`user:${evt.driverId}`).emit('TRIP_COMPLETED', evt);
          } else if (evt.type === 'TRIP_REASSIGNED') {
            if (evt.previousDriverId && evt.previousDriverId !== evt.driverId) {
              this.server.to(`user:${evt.previousDriverId}`).emit('TRIP_CANCELLED', {
                tripId: evt.tripId,
                reason: 'ศูนย์ควบคุมโอนย้ายงานให้คนขับคันอื่น',
              });
            }
            if (evt.driverId) {
              this.server.to(`user:${evt.driverId}`).emit('ADMIN_MANUAL_ASSIGNMENT', evt);
              this.server.to(`user:${evt.driverId}`).emit('RIDE_OFFER', { trip: evt.trip, autoAssigned: true });
            }
            if (evt.passengerId) {
              this.server.to(`user:${evt.passengerId}`).emit('TRIP_ACCEPT', {
                tripId: evt.tripId,
                driver: evt.driver,
              });
            }
          }
        } catch {}
      } else if (channel === 'admin:broadcast') {
        try {
          const msg = JSON.parse(data);
          if (msg.targetAudience === 'DRIVERS') {
            this.server.emit('PLATFORM_ANNOUNCEMENT', msg);
          } else if (msg.targetAudience === 'PASSENGERS') {
            this.server.emit('PLATFORM_ANNOUNCEMENT', msg);
          } else {
            this.server.emit('PLATFORM_ANNOUNCEMENT', msg);
          }
          this.server.to('admin').emit('ADMIN_BROADCAST_SENT', msg);
        } catch {}
      }
    });
    // Best-effort resume: a schema without the trips table (e.g. partial
    // dev DBs) must not prevent boot.
    try {
      const restoredTripIds = await this.passengerService.resumeSearchingTrips();
      for (const tripId of restoredTripIds) void this.offerTripToNextDriver(tripId);
    } catch (err: any) {
      console.warn('Skipping trip resume on boot:', err?.message || err);
    }
  }

  async onModuleDestroy() {
    await Promise.allSettled([this.subscriber.quit(), this.redis.quit()]);
  }

  private async offerTripToNextDriver(tripId: string) {
    const lockKey = `dispatch:${tripId}:lock`;
    const acquired = await this.redis.set(lockKey, '1', 'EX', 10, 'NX');
    if (!acquired) return;

    try {
      const trip = await this.passengerService.getTripForDispatch(tripId);
      if (!trip || trip.status !== 'SEARCHING') return;

      const serviceType = (trip as any).service_type || (trip as any).serviceType || 'MOTO';

      // ==========================================
      // SERVICE TYPE ROUTER (STAGE 3)
      // ==========================================
      if (serviceType === 'TAXI') {
        if (this.taxiMatchingService) {
          const telemetry = await this.taxiMatchingService.dispatchTaxiTrip(tripId);
          if (telemetry.finalState === 'OFFER_SENT' && telemetry.assignedDriverId) {
            const pendingOfferId = await this.redis.get(`driver:${telemetry.assignedDriverId}:pending_offer`);
            const offer = pendingOfferId ? await this.taxiMatchingService.getOffer(pendingOfferId) : null;
            if (offer) {
              this.server.to(`user:${telemetry.assignedDriverId}`).emit('TAXI_RIDE_OFFER', {
                offer,
                trip,
                expiresInSeconds: offer.timeoutSeconds,
              });
              void this.redis.publish('push:job-offer', JSON.stringify({
                driverId: telemetry.assignedDriverId, tripId, serviceType: 'TAXI',
                pickupAddress: (trip as any)?.pickup?.address, expiresInSeconds: offer.timeoutSeconds,
              })).catch(() => undefined);
              setTimeout(
                () => void this.expireTaxiOffer(tripId, offer.offerId, telemetry.assignedDriverId!)
                  .catch((e) => this.logger.error(`Taxi offer expiry failed for ${tripId}: ${e?.message || e}`)),
                offer.timeoutSeconds * 1000,
              );
            }
          } else if (telemetry.finalState === 'NO_DRIVER_FOUND') {
            this.server.to(`user:${trip.passengerId}`).emit('NO_TAXI_AVAILABLE', { tripId });
          }
        }
        return;
      }

      // One offer at a time. Dispatch is triggered from several places (request, outbox, every driver
      // coming online), and a second offer would take the job away from the driver reading the first.
      const [pendingDriver, pendingUntil] = await this.redis.hmget(`trip:${tripId}`, 'offeredDriverId', 'offerExpiresAt');
      if (pendingDriver && Number(pendingUntil) > Date.now()) return;

      // Existing MOTO Engine: FairQueueService with 100m Win Station Geofence (Preserved 100%)
      let driverId: string | null = null;
      let stationId: string | null = null;

      // Prioritize preferred driver if specified
      if ((trip as any).preferredDriverId) {
        driverId = (trip as any).preferredDriverId;
      } else {
        for (const candidateStation of this.fairQueueService.rankStationsByDistance(trip.pickup.lat, trip.pickup.lng)) {
          driverId = await this.fairQueueService.popBestDriver(candidateStation);
          if (driverId) {
            stationId = candidateStation;
            break;
          }
        }
      }

      if (!driverId) {
        this.server.to(`user:${trip.passengerId}`).emit('DISPATCH_WAITING', { tripId });
        return;
      }

      await this.redis.hset(`trip:${tripId}`, 'offeredDriverId', driverId, 'stationId', stationId || '',
        'offerExpiresAt', String(Date.now() + 15_000));
      this.server.to(`user:${driverId}`).emit('RIDE_OFFER', {
        trip,
        expiresInSeconds: 15,
      });
      // Background alert (app hidden / screen locked) via Web Push; see common/push.service.ts.
      void this.redis.publish('push:job-offer', JSON.stringify({
        driverId, tripId, serviceType: 'MOTO', pickupAddress: (trip as any)?.pickup?.address, expiresInSeconds: 15,
      })).catch(() => undefined);

      setTimeout(() => void this.expireDriverOffer(tripId, driverId!, stationId)
        .catch((e) => this.logger.error(`Offer expiry failed for ${tripId}: ${e?.message || e}`)), 15000);
    } catch (e) {
      // Every caller is fire-and-forget: an error here must not take the whole API down.
      this.logger.error(`Dispatch failed for ${tripId}: ${e?.message || e}`);
    } finally {
      await this.redis.del(lockKey);
    }
  }

  private async expireDriverOffer(tripId: string, driverId: string, stationId: string | null) {
    const [status, offeredDriverId] = await this.redis.hmget(`trip:${tripId}`, 'status', 'offeredDriverId');
    if (status !== 'SEARCHING' || offeredDriverId !== driverId) return;
    await this.redis.hdel(`trip:${tripId}`, 'offeredDriverId');
    if (stationId) await this.fairQueueService.handleTimeout(stationId, driverId);
    await this.offerTripToNextDriver(tripId);
  }

  private async expireTaxiOffer(tripId: string, offerId: string, driverId: string) {
    if (!this.taxiMatchingService) return;
    const offer = await this.taxiMatchingService.getOffer(offerId);
    if (!offer || offer.state !== 'OFFERED') return;
    await this.taxiMatchingService.rejectOffer(driverId, offerId, 'TIMEOUT');
    await this.offerTripToNextDriver(tripId);
  }

  // --- CONNECTION WITH JWT AUTH ---

  async handleConnection(client: Socket) {
    try {
      const token =
        (client.handshake.auth?.token as string) ||
        (client.handshake.headers?.authorization as string)?.replace('Bearer ', '') ||
        this.getCookie(client.handshake.headers?.cookie, SESSION_COOKIES[sessionKind(client.handshake)].access);

      if (!token) throw new UnauthorizedException('No token');

      const payload = this.jwtService.verify(token);
      if (payload?.jti) {
        const revoked = await this.redis.get(`revoked:jti:${payload.jti}`).catch((err) => {
          if (process.env.NODE_ENV === 'production') throw err;
          return null;
        });
        if (revoked) throw new UnauthorizedException('Token revoked');
      }
      this.connectedUsers.set(client.id, { userId: payload.sub, role: payload.role });

      // Join personal room + Admin War Room for all admin staff roles
      client.join(`user:${payload.sub}`);
      const adminRoles = new Set([
        'SUPER_ADMIN', 'ADMIN', 'OPERATIONS', 'SECURITY', 'SAFETY',
        'FINANCE', 'SUPPORT', 'MARKETING', 'REGIONAL_ADMIN', 'WIN_LEADER',
        'AUDITOR',
      ]);
      if (adminRoles.has(normalizeRole(payload.role))) {
        client.join('admin');
      }
      this.logger.log(`[WS] Connected: ${client.id} (${payload.role} ${payload.sub})`);

      let activeTripId: string | null = null;
      // Restore active state upon reconnection
      if (payload.role === 'DRIVER') {
        const activeTrip = await this.driverService.getActiveTripForDriver(payload.sub);
        activeTripId = activeTrip?.id ?? null;
        if (activeTrip) {
          client.join(`trip:${activeTrip.id}`);
          client.emit('STATE_RESTORED', {
            type: 'ACTIVE_TRIP',
            trip: activeTrip,
          });
          this.logger.log(`[WS] Restored active trip ${activeTrip.id} for Driver ${payload.sub}`);
        }
      } else if (payload.role === 'PASSENGER') {
        const activeTrip = await this.passengerService.getActiveTripForPassenger(payload.sub);
        activeTripId = activeTrip?.id ?? null;
        if (activeTrip) {
          const driver = await this.driverService.getPublicDriver(
            activeTrip.driver_id,
            activeTrip.vehicle_id,
            (activeTrip.service_type as any) || 'MOTO',
          );
          client.join(`trip:${activeTrip.id}`);
          client.emit('STATE_RESTORED', {
            type: 'ACTIVE_TRIP',
            trip: { ...activeTrip, driver },
          });
          this.logger.log(`[WS] Restored active trip ${activeTrip.id} for Passenger ${payload.sub}`);
        }
      }
      // Messages sent before this point are dropped, so clients hold theirs until they see it.
      client.emit('SESSION_READY', { activeTripId });
    } catch (err) {
      this.logger.warn(`[WS] Rejected unauthenticated connection: ${client.id}`);
      client.emit('AUTH_ERROR', { message: 'Authentication required' });
      client.disconnect(true);
    }
  }

  private getCookie(header: string | undefined, name: string): string | undefined {
    if (!header) return undefined;
    for (const part of header.split(';')) {
      const [key, ...value] = part.trim().split('=');
      if (key === name) return decodeURIComponent(value.join('='));
    }
    return undefined;
  }

  handleDisconnect(client: Socket) {
    const user = this.connectedUsers.get(client.id);
    if (user) {
      this.logger.log(`[WS] Disconnected: ${client.id} (${user.role} ${user.userId})`);
    }
    this.connectedUsers.delete(client.id);
  }

  private getUser(client: Socket) {
    return this.connectedUsers.get(client.id);
  }

  // --- DRIVER: STATUS ---

  @SubscribeMessage('DRIVER_UPDATE_STATUS')
  async handleDriverStatus(@MessageBody() data: any, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;

    if (data?.status === 'OFFLINE') {
      await this.driverService.goOffline(user.userId);
      return;
    }
    if (!data?.location || !['IDLE', 'BUSY'].includes(data.status)) return;

    // The trip in the database decides, not the phone: a late IDLE must not free a driver on a job.
    const trip = await this.driverService.getActiveTripForDriver(user.userId);
    if (data.status === 'IDLE' && !trip) {
      try {
        await assertDriverMayWork(this.driverService, user.userId);
      } catch (e) {
        client.emit('DRIVER_ONLINE_DENIED', { message: e.message });
        return;
      }
      const res = await this.driverService.goOnline({
        driverId: user.userId,
        lat: data.location.lat,
        lng: data.location.lng,
      });
      client.emit('SYSTEM_MESSAGE', { text: res.message, status: res.status });
      const waitingTrips = await this.passengerService.getSearchingTripIds();
      for (const tripId of waitingTrips) void this.offerTripToNextDriver(tripId);
    } else {
      await this.driverService.updateLiveLocation(user.userId, data.location.lat, data.location.lng);
      if (trip) {
        this.server.to(`trip:${trip.id}`).emit('DRIVER_LOCATION_UPDATE', {
          tripId: trip.id,
          lat: data.location.lat,
          lng: data.location.lng,
        });
        await this.driverService.recordRideProgress(trip, data.location.lat, data.location.lng);
        void this.checkRouteDeviation(trip, user.userId, data.location.lat, data.location.lng);
      }
    }
  }

  // --- DRIVER: LOCATION (real-time broadcast) ---

  @SubscribeMessage('DRIVER_LOCATION_UPDATE')
  async handleDriverLocation(@MessageBody() data: { lat: number; lng: number; heading?: number }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;
    if (typeof data?.lat === 'number' && typeof data?.lng === 'number') {
      await this.driverService.updateLiveLocation(user.userId, data.lat, data.lng);
    }
    const trip = await this.driverService.getActiveTripForDriver(user.userId);
    if (!trip) return;
    this.server.to(`trip:${trip.id}`).emit('DRIVER_LOCATION_UPDATE', { tripId: trip.id, ...data });
    await this.driverService.recordRideProgress(trip, data.lat, data.lng);
    void this.checkRouteDeviation(trip, user.userId, data.lat, data.lng);
  }

  /**
   * Detects sustained route deviation during an active trip and notifies the
   * passenger, driver and admin ops room. Detection is stateful server-side so
   * a single GPS outlier never raises an alert.
   */
  private async checkRouteDeviation(trip: any, driverId: string, lat: number, lng: number) {
    try {
      const result = await this.routeDeviationService.evaluate(trip, driverId, lat, lng);
      if (!result?.event) return;

      const payload = {
        tripId: trip.id,
        type: result.event,
        distanceM: Math.round(result.distanceM),
        thresholdM: Math.round(result.thresholdM),
        lat,
        lng,
        at: new Date().toISOString(),
      };

      this.server
        .to(`trip:${trip.id}`)
        .to(`user:${driverId}`)
        .emit('TRIP_OFF_ROUTE', payload);
      if (trip.passengerId) {
        this.server.to(`user:${trip.passengerId}`).emit('TRIP_OFF_ROUTE', payload);
      }
      this.server.to('admin').emit('ADMIN_TRIP_OFF_ROUTE', payload);

      this.logger.warn(
        `${result.event} trip=${trip.id} driver=${driverId} ` +
          `distance=${payload.distanceM}m threshold=${payload.thresholdM}m`,
      );
    } catch (error: any) {
      this.logger.warn(`off-route check failed: ${error?.message || error}`);
    }
  }

  /** The position sent with a button press counts as ride proof too: the screen may have been off until then. */
  private async recordTripPoint(driverId: string, data: { tripId: string; lat?: number; lng?: number }) {
    if (typeof data?.lat !== 'number' || typeof data?.lng !== 'number') return;
    const trip = await this.driverService.getActiveTripForDriver(driverId);
    if (trip?.id === data.tripId) await this.driverService.recordRideProgress(trip, data.lat, data.lng);
  }

  // --- DRIVER: TRIP ACTIONS ---

  @SubscribeMessage('TRIP_ACCEPT')
  async handleTripAccept(@MessageBody() data: TripActionDto & { passengerId?: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;
    try {
      data.driverId = user.userId;
      await assertDriverMayWork(this.driverService, user.userId);
      const offeredDriverId = await this.redis.hget(`trip:${data.tripId}`, 'offeredDriverId');
      if (offeredDriverId !== user.userId) throw new UnauthorizedException('Trip was not offered to this driver');
      const result = await this.driverService.acceptTrip(data);
      await this.redis.hdel(`trip:${data.tripId}`, 'offeredDriverId');
      // Publish ride accepted event for passenger push notification
      await this.redis.publish('ride:accepted', JSON.stringify({
        tripId: data.tripId,
        passengerId: result.passengerId,
        driver: result.driver,
      }));
      client.join(`trip:${data.tripId}`);
      this.server.to(`user:${result.passengerId}`).emit('TRIP_ACCEPT', {
        tripId: data.tripId,
        driver: result.driver,
      });
      this.server.to(`trip:${data.tripId}`).emit('TRIP_STATUS_UPDATE', { tripId: data.tripId, status: 'ACCEPTED', driver: result.driver });
    } catch (e) {
      client.emit('TRIP_ERROR', { message: e.message });
    }
  }

  @SubscribeMessage('TRIP_REJECT')
  async handleTripReject(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;
    const [offeredDriverId, stationId] = await this.redis.hmget(`trip:${data.tripId}`, 'offeredDriverId', 'stationId');
    if (offeredDriverId !== user.userId) return;
    await this.redis.hdel(`trip:${data.tripId}`, 'offeredDriverId');
    // Publish ride cancelled event for passenger push notification
    await this.redis.publish('ride:trip-cancelled', JSON.stringify({ tripId: data.tripId }));
    if (stationId) await this.fairQueueService.handleTimeout(stationId, user.userId);
    await this.offerTripToNextDriver(data.tripId);
  }

  /** Driver gives up a job they already accepted; the passenger is told and refunded. */
  @SubscribeMessage('TRIP_DRIVER_CANCEL')
  async handleTripDriverCancel(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;
    try {
      // cancelRide publishes the cancellation; the relay above tells both sides.
      await this.passengerService.cancelRideByDriver(data.tripId, user.userId);
    } catch (e) {
      client.emit('TRIP_ERROR', { message: e.message });
    }
  }

  @SubscribeMessage('TRIP_DRIVER_ARRIVED')
  async handleDriverArrived(
    @MessageBody() data: { tripId: string; lat?: number; lng?: number; accuracyMeters?: number; clientTimestamp?: number },
    @ConnectedSocket() client: Socket
  ) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;
    try {
      await this.recordTripPoint(user.userId, data);
      const result = await this.driverService.markDriverArrived(user.userId, data.tripId, data);
      // Publish driver arriving event for passenger push notification
      await this.redis.publish('ride:driver-arriving', JSON.stringify({ tripId: data.tripId }));
      this.server.to(`trip:${data.tripId}`).emit('TRIP_STATUS_UPDATE', {
        tripId: data.tripId,
        status: 'DRIVER_ARRIVED',
        arrivalVerified: result.arrivalVerified,
        verificationStatus: result.verificationStatus,
        distanceToPickupMeters: result.distanceToPickupMeters,
      });
      client.emit('TRIP_ARRIVED_CONFIRMED', result);
    } catch (e) {
      client.emit('TRIP_ERROR', { message: e.message });
    }
  }

  @SubscribeMessage('TRIP_START')
  async handleTripStart(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;
    try {
      await this.driverService.startTrip(user.userId, data.tripId);
      this.server.to(`trip:${data.tripId}`).emit('TRIP_STATUS_UPDATE', { tripId: data.tripId, status: 'IN_PROGRESS' });
    } catch (e) {
      client.emit('TRIP_ERROR', { message: e.message });
    }
  }

  @SubscribeMessage('TRIP_COMPLETE')
  async handleTripComplete(@MessageBody() data: { tripId: string; lat?: number; lng?: number }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') return;
    try {
      await this.recordTripPoint(user.userId, data);
      await this.driverService.completeTrip({ driverId: user.userId, tripId: data.tripId });
      // Publish trip completed event for passenger push notification
      await this.redis.publish('ride:trip-completed', JSON.stringify({ tripId: data.tripId }));
      this.server.to(`trip:${data.tripId}`).emit('TRIP_STATUS_UPDATE', { tripId: data.tripId, status: 'COMPLETED' });
      this.server.to(`trip:${data.tripId}`).emit('TRIP_COMPLETE', { tripId: data.tripId });
    } catch (e) {
      client.emit('TRIP_ERROR', { message: e.message });
    }
  }

  @SubscribeMessage('TRIP_JOIN_ROOM')
  async handleTripJoinRoom(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || !(await this.passengerService.canAccessTrip(data.tripId, user.userId))) {
      client.emit('TRIP_ERROR', { message: 'Trip access denied' });
      return;
    }
    client.join(`trip:${data.tripId}`);
  }

  // --- PASSENGER: CANCEL ---

  @SubscribeMessage('RIDE_CANCEL')
  async handleRideCancel(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || user.role !== 'PASSENGER' || !(await this.passengerService.canAccessTrip(data.tripId, user.userId))) return;
    this.server.to(`trip:${data.tripId}`).emit('RIDE_CANCEL', { tripId: data.tripId });
  }

  // --- CHAT ---

  @SubscribeMessage('CHAT_JOIN_ROOM')
  async handleChatJoinRoom(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || !(await this.passengerService.canAccessTrip(data.tripId, user.userId))) {
      client.emit('CHAT_ERROR', { message: 'Trip access denied' });
      return;
    }
    client.join(`trip:${data.tripId}`);
  }

  @SubscribeMessage('CHAT_LEAVE_ROOM')
  handleChatLeaveRoom() {
    // Closing the chat must not leave the room: it also carries trip status and the live location.
  }

  @SubscribeMessage('CHAT_SEND')
  async handleChatSend(@MessageBody() data: { tripId: string; content: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || !(await this.passengerService.canAccessTrip(data.tripId, user.userId))) {
      client.emit('CHAT_ERROR', { message: 'Trip access denied' });
      return;
    }
    try {
      const content = (data.content || '').trim().slice(0, 500);
      if (!content) {
        client.emit('CHAT_ERROR', { message: 'Message cannot be empty' });
        return;
      }
      const savedMessage = await this.chatService.saveMessage({
        tripId: data.tripId,
        senderId: user.userId,
        senderType: user.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER',
        content,
      });
      this.server.to(`trip:${data.tripId}`).emit('CHAT_RECEIVE', savedMessage);
    } catch {
      client.emit('CHAT_ERROR', { message: 'Failed to send message' });
    }
  }

  @SubscribeMessage('CHAT_GET_HISTORY')
  async handleChatGetHistory(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    try {
      const user = this.getUser(client);
      if (!user || !(await this.passengerService.canAccessTrip(data.tripId, user.userId))) {
        client.emit('CHAT_ERROR', { message: 'Trip access denied' });
        return;
      }
      const messages = await this.chatService.getMessagesByTripId(data.tripId);
      client.emit('CHAT_HISTORY', { tripId: data.tripId, messages });
    } catch (e) {
      this.logger.error(`Chat history error: ${e.message}`);
    }
  }

  @SubscribeMessage('CHAT_TYPING')
  async handleChatTyping(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || !(await this.passengerService.canAccessTrip(data.tripId, user.userId))) return;
    client.to(`trip:${data.tripId}`).emit('CHAT_TYPING', { tripId: data.tripId, senderId: user.userId });
  }

  @SubscribeMessage('CHAT_MARK_READ')
  async handleChatMarkRead(@MessageBody() data: { tripId: string }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user || !(await this.passengerService.canAccessTrip(data.tripId, user.userId))) return;
    try {
      await this.chatService.markMessagesAsRead(data.tripId, user.userId);
      this.server.to(`trip:${data.tripId}`).emit('CHAT_READ_RECEIPT', { tripId: data.tripId, readerId: user.userId });
    } catch (e) {
      this.logger.error(`Mark read error: ${e.message}`);
    }
  }

  // --- SOS ---

  @SubscribeMessage('SOS_TRIGGER')
  handleSOSTrigger(@MessageBody() data: { tripId?: string; location: { lat: number; lng: number } }, @ConnectedSocket() client: Socket) {
    const user = this.getUser(client);
    if (!user) return;

    void this.sosService.createEvent({
      userId: user.userId,
      userType: user.role === 'DRIVER' ? 'DRIVER' : 'PASSENGER',
      tripId: data.tripId,
      location: data.location,
    }).then((event) => {
      this.logger.warn(`SOS by ${user.role} ${user.userId}`);
      this.server.to('admin').emit('ADMIN_SOS_ALERT', {
        id: event.id,
        userId: user.userId,
        userType: user.role,
        tripId: data.tripId,
        location: data.location,
        timestamp: event.created_at,
        status: 'ACTIVE',
      });
      client.emit('SOS_ACKNOWLEDGED', { message: 'SOS acknowledged. Help is on the way.' });
    }).catch((err) => {
      this.logger.error(`SOS create failed: ${err.message}`);
      client.emit('SOS_ERROR', { message: 'Failed to create SOS alert' });
    });
  }

  // --- TAXI DISPATCH WEBSOCKET EVENTS (STAGE 3) ---

  @SubscribeMessage('TAXI_OFFER_ACCEPT')
  async handleTaxiOfferAccept(
    @MessageBody() data: { offerId: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') {
      throw new UnauthorizedException('Only drivers can accept taxi offers');
    }
    if (!this.taxiMatchingService) {
      throw new UnauthorizedException('Taxi matching engine not available');
    }
    let result: Awaited<ReturnType<TaxiMatchingService['acceptOffer']>>;
    try {
      await this.driverService.assertNotRiding(user.userId);
      result = await this.taxiMatchingService.acceptOffer(user.userId, data.offerId);
    } catch (e) {
      client.emit('TRIP_ERROR', { message: e.message });
      return;
    }
    client.join(`trip:${result.tripId}`);
    client.emit('TAXI_OFFER_ACCEPTED', result);

    const trip = await this.passengerService.getTripForDispatch(result.tripId);
    const driver = await this.driverService.getPublicDriver(
      user.userId,
      (trip as any)?.vehicleId || (trip as any)?.vehicle_id,
      'TAXI',
    );
    if (trip?.passengerId) {
      this.server.to(`user:${trip.passengerId}`).emit('TRIP_ACCEPT', {
        tripId: result.tripId,
        driver,
      });
    }
    this.server.to(`trip:${result.tripId}`).emit('TRIP_STATUS_UPDATE', {
      tripId: result.tripId,
      status: 'ACCEPTED',
      driver,
    });
    return result;
  }

  @SubscribeMessage('TAXI_OFFER_REJECT')
  async handleTaxiOfferReject(
    @MessageBody() data: { offerId: string; reason?: string },
    @ConnectedSocket() client: Socket,
  ) {
    const user = this.getUser(client);
    if (!user || user.role !== 'DRIVER') {
      throw new UnauthorizedException('Only drivers can reject taxi offers');
    }
    if (!this.taxiMatchingService) return { success: true };
    const res = await this.taxiMatchingService.rejectOffer(user.userId, data.offerId, data.reason);
    if (res.tripId) {
      void this.offerTripToNextDriver(res.tripId);
    }
    return res;
  }
}
