import { PublicQrController } from './public-qr.controller';
import { Module, Global } from '@nestjs/common';
import { APP_INTERCEPTOR, APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler'; // Security: Rate Limiting
import { join } from 'path';
import Redis from 'ioredis';

import { FairQueueService } from './fair-queue.service';
import { SmsService } from './sms.service';
import { OtpProviderService } from './common/otp-provider.service';
import { MapService } from './map.service';
import { MapController } from './map.controller';

import { DriverEntity } from './entities/driver.entity';
import { TripEntity } from './entities/trip.entity';
import { ChatMessageEntity } from './entities/chat.entity';
import { PassengerEntity } from './entities/passenger.entity';
import { AuditLogEntity } from './entities/audit-log.entity';
import { RefreshTokenEntity } from './entities/refresh-token.entity';
import { DriverDocumentEntity } from './entities/driver-document.entity';
import { DriverPreferenceEntity } from './entities/driver-preference.entity';
import { DriverTrainingStatusEntity } from './entities/driver-training-status.entity';
import { AdminEntity } from './entities/admin.entity';
import { DriverVehicleEntity } from './entities/driver-vehicle.entity';
import { VehicleDocumentEntity } from './entities/vehicle-document.entity';
import { DriverServiceProfileEntity } from './entities/driver-service-profile.entity';
import { DriverActiveAssignmentEntity } from './entities/driver-active-assignment.entity';
import { OutboxEventEntity } from './entities/outbox-event.entity';

import { AppGateway } from './app.gateway';

import { DriverController, TripController } from './driver.controller';
import { DriverLocationController, TrafficController } from './traffic/traffic.controller';
import { TrafficService } from './traffic/traffic.service';
import { TrafficEtaService } from './traffic/traffic-eta.service';
import { TrafficAggregationWorker } from './traffic/traffic-aggregation.worker';
import { RoutingController } from './routing/routing.controller';
import { RoutingService } from './routing/routing.service';
import { OutboxWorker } from './outbox.worker';
import { RideRequestController } from './ride-request/ride-request.controller';
import { RideRequestService } from './ride-request/ride-request.service';
import { DriverService } from './driver.service';

import { PassengerController, PublicTrackController, RideController } from './passenger.controller';
import { OtpController } from './otp.controller';
import { PassengerService } from './passenger.service';
import { TopupReconcileWorker } from './payments/topup-reconcile.worker';
import { PassengerPushService, PassengerPushTokenController } from './passenger-push.service';
import { PassengerPassService } from './passenger-pass.service';
import { PassengerLocationService } from './passenger-location.service';
import { AdminPassController, PassengerPassController, PublicPassController } from './passenger-pass.controller';
import { ReferralService } from './referral.service';
import { RoleSwitchService } from './role-switch.service';
import { RoleSwitchController } from './role-switch.controller';
import { DriverRewardService } from './driver-reward.service';
import { AdminDriverRewardController, DriverRewardController } from './driver-reward.controller';
import { AdminReferralController, DriverReferralController, ReferralCodeController } from './referral.controller';

import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { HealthController } from './health.controller';
import { UploadController } from './common/upload.controller';
import { S3Service } from './common/s3.service';
import { BankTransferService } from './bank-transfer.service';
import { AdminBankTransferController, PassengerBankTransferController } from './bank-transfer.controller';
import { AuditLogService } from './common/audit-log.service';

import { CreditController } from './credit.controller';
import { CreditService } from './credit.service';
import { PromotionService } from './promotion.service';
import { ChatService } from './chat.service';
import { SosService } from './sos.service';
import { AuthModule } from './auth/auth.module'; // NEW

import { LoggingInterceptor, ResilienceInterceptor } from './common/interceptors';
import { CsrfOriginGuard } from './common/csrf-origin.guard';
import { AiService } from './ai.service';
import { DatabaseMigrationService } from './database/database-migration.service';
import { TaxiMatchingService } from './taxi-matching.service';
import { OutboxService } from './common/outbox.service';
import { FareEstimationService } from './fare-estimation.service';
import { ServiceZoneService } from './service-zone.service';
import { StationService } from './station.service';
import { BroadcastService } from './broadcast.service';
import { SupportGovernanceService } from './support-governance.service';
import { RouteDeviationService } from './route-deviation.service';
import { ServicePricingService } from './pricing/service-pricing.service';
import { ServicePricingController } from './pricing/service-pricing.controller';
import { ConsentAdminController } from './common/consent.controller';
import { OtpMetricsController } from './common/otp-metrics';
import { ScheduledRideWorker } from './scheduled-ride.worker';
import { RoleNameMigration } from './common/role-normalize';
import { PushService, PushTokenController } from './common/push.service';
import { PublicPlatformModule } from './public-platform/public-platform.module';
import { HospitalWheelchairModule } from './hospital-wheelchair/hospital-wheelchair.module';
import { DisasterResponseModule } from './disaster-response/disaster-response.module';

@Global()
@Module({
  imports: [
    AuthModule, // NEW
    PublicPlatformModule, // GOZIPP Public Foundation (additive; isolated from MOTO)
    HospitalWheelchairModule, // GOZIPP Hospital Wheelchair R1.0 (additive on PublicPlatformModule)
    DisasterResponseModule, // GOZIPP Disaster Response R1.0 (additive on PublicPlatformModule)
    // 1. Config Module
    ConfigModule.forRoot({
      isGlobal: true,
    }),

    // 2. Security: Rate Limiting (Prevent DDoS/Spam)
    ThrottlerModule.forRoot([{
      ttl: 60000, // 1 minute
      limit: 100, // Max 100 requests per minute per IP
    }]),

    // 3. JWT Authentication Module
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret) {
          throw new Error('JWT_SECRET is missing in environment variables!');
        }
        return {
          secret: secret,
          signOptions: { expiresIn: '1h' }, // Reduced from 7d to 1h for better security (Refresh Token flow to come)
        };
      },
      inject: [ConfigService],
    }),

    // 4. Serve React Frontend
    ServeStaticModule.forRoot({
      rootPath: join((process as any).cwd(), 'client_build'),
      exclude: ['/api/(.*)'],
    }),
    // NOTE: /uploads is intentionally NOT statically served. Files are served
    // only via authenticated GET /api/v1/upload/file/:folder/:name (see UploadController),
    // which validates the key shape and forces non-executable content headers.

    // 5. Database — PostgreSQL + PostGIS
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '5432'),
      username: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'gozipp_db',
      entities: [
        DriverEntity,
        TripEntity,
        ChatMessageEntity,
        PassengerEntity,
        AuditLogEntity,
        RefreshTokenEntity,
        DriverDocumentEntity,
        DriverPreferenceEntity,
        DriverTrainingStatusEntity,
        AdminEntity,
        DriverVehicleEntity,
        VehicleDocumentEntity,
        DriverServiceProfileEntity,
        DriverActiveAssignmentEntity,
        __dirname + '/**/*.entity{.ts,.js}',
      ],
      // CRITICAL FOR PRODUCTION: Disable synchronize to prevent data loss
      synchronize: false,
      logging: process.env.NODE_ENV !== 'production',
      retryAttempts: 3,
      retryDelay: 3000,
      ssl: process.env.DB_SSL === 'true' || process.env.DB_HOST?.includes('supabase.co') || process.env.DB_HOST?.includes('neon.tech') || process.env.DB_HOST?.includes('rds.amazonaws.com')
        ? {
            rejectUnauthorized: process.env.DB_SSL_CA ? true : process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true',
            ...(process.env.DB_SSL_CA ? { ca: process.env.DB_SSL_CA } : {}),
          }
        : false,
      extra: { max: parseInt(process.env.DB_POOL_MAX || '15', 10), idleTimeoutMillis: 30000 },
      autoLoadEntities: true,
    }),

    TypeOrmModule.forFeature([
      DriverEntity,
      TripEntity,
      ChatMessageEntity,
      PassengerEntity,
      AuditLogEntity,
      RefreshTokenEntity,
      DriverDocumentEntity,
      DriverPreferenceEntity,
      DriverTrainingStatusEntity,
      AdminEntity,
      DriverVehicleEntity,
      VehicleDocumentEntity,
      DriverServiceProfileEntity,
      DriverActiveAssignmentEntity,
      OutboxEventEntity,
    ]),
  ],
  controllers: [
    PushTokenController,
    ConsentAdminController,
    OtpMetricsController,
    DriverController,
    TripController,
    PassengerController,
    RideController,
    OtpController,
    PublicTrackController,
    AdminController,
    HealthController,
    CreditController,
    PassengerPushTokenController,
    PassengerBankTransferController,
    PassengerPassController,
    ReferralCodeController,
    DriverReferralController,
    AdminReferralController,
    DriverRewardController,
    AdminDriverRewardController,
    RoleSwitchController,
    PublicPassController,
    PublicQrController,
    AdminPassController,
    AdminBankTransferController,
    UploadController, // NEW
    ServicePricingController,
    DriverLocationController,
    TrafficController,
    RoutingController,
    RideRequestController,
    MapController,
  ],
  providers: [
    PushService,
    RoleNameMigration,
    ScheduledRideWorker,
    AppGateway,
    FairQueueService,
    SmsService,
    OtpProviderService,
    MapService,
    DriverService,
    PassengerService,
    PassengerPushService,
    PassengerPassService,
    PassengerLocationService,
    ReferralService,
    DriverRewardService,
    RoleSwitchService,
    AdminService,
    AiService,
    CreditService,
    BankTransferService,
    TopupReconcileWorker,
    PromotionService,
    ChatService,
    SosService,
    AuditLogService,
    S3Service,
    DatabaseMigrationService,
    TaxiMatchingService,
    OutboxService,
    FareEstimationService,
    ServiceZoneService,
    StationService,
    BroadcastService,
    SupportGovernanceService,
    RouteDeviationService,
    ServicePricingService,
    TrafficService,
    TrafficEtaService,
    TrafficAggregationWorker,
    RoutingService,
    RideRequestService,
    OutboxWorker,
    {
      provide: 'REDIS_CLIENT',
      useFactory: () => {
        return new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
          maxRetriesPerRequest: 3,
          lazyConnect: true,
        });
      },
    },
    // Add Throttler & CSRF Origin Guards globally
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: CsrfOriginGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResilienceInterceptor },
  ],
  exports: [JwtModule, SmsService, OtpProviderService, MapService, AiService, TaxiMatchingService]
})
export class AppModule { }
