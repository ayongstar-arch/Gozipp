import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import Redis from 'ioredis';

import { PublicOrganizationEntity } from './entities/public-organization.entity';
import { PublicOrganizationMemberEntity } from './entities/public-organization-member.entity';
import { PublicProviderEntity } from './entities/public-provider.entity';
import { PublicProviderVerificationEntity } from './entities/public-provider-verification.entity';
import { PublicServiceTypeEntity } from './entities/public-service-type.entity';
import { PublicServiceAreaEntity } from './entities/public-service-area.entity';
import { PublicAuditLogEntity } from './entities/public-audit-log.entity';
import { PublicServiceRequestEntity } from './entities/public-service-request.entity';
import { PublicAssignmentEntity } from './entities/public-assignment.entity';
import {
  PublicShuttleRouteEntity,
  PublicShuttleStopEntity,
  PublicEmergencyHandoffLogEntity,
  PublicVehicleEntity,
  PublicVehicleDocumentEntity,
} from './entities/public-shuttle-and-handoff.entity';

import { PublicPlatformMigrationService } from './public-platform-migration.service';
import { PublicAuditService } from './public-audit.service';
import { OrganizationRegistryService } from './organization-registry.service';
import { ProviderRegistryService } from './provider-registry.service';
import { ProviderVerificationService } from './provider-verification.service';
import { ServiceCatalogService } from './service-catalog.service';
import { ServiceAreaService } from './service-area.service';
import { DispatchService } from './dispatch.service';
import { TenantRlsService } from './tenant-rls.service';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  TenantGuard,
  OrgRolesGuard,
} from './network-tenant.guards';
import { EmergencyHandoffService } from './emergency-handoff.service';
import { OrgPortalService } from './org-portal.service';
import { PublicOfferExpiryWorker } from './public-offer-expiry.worker';
import { CitizenShuttleService } from './citizen-shuttle.service';
import { ProviderPortalService } from './provider-portal.service';
import { PublicScheduledAndRetentionWorker } from './public-scheduled-and-retention.worker';
import { PublicNetworkGateway } from './public-network.gateway';
import { PublicShuttleDispatchEngine } from './public-shuttle-dispatch.service';

import { NetworkOrganizationController } from './organization.controller';
import { NetworkProviderController } from './provider.controller';
import { NetworkServiceCatalogController } from './service-catalog.controller';
import { NetworkServiceAreaController } from './service-area.controller';
import { NetworkAuditController } from './audit.controller';
import { NetworkDispatchController } from './dispatch.controller';
import { NetworkEmergencyController } from './emergency-handoff.controller';
import { NetworkOrgAuthController } from './org-auth.controller';
import { NetworkOrgController } from './org-portal.controller';
import { NetworkPlatformFlagsController } from './platform-flags.controller';
import { NetworkCitizenShuttleController } from './citizen-shuttle.controller';
import { NetworkProviderAuthController } from './provider-auth.controller';
import { NetworkProviderPortalController } from './provider-portal.controller';

/**
 * GOZIPP Public — Foundation modules (Stage 2 of the master prompt): Organization Registry,
 * Provider Registry, Verification Workflow, Service Catalog, Service Areas, Public Audit.
 *
 * Deliberately isolated from MOTO: no provider here is ever offered a MOTO/TAXI trip, and no
 * service here reads or writes FairQueueService, win:* Redis keys, trips, or the points wallet.
 * Stage 3a (this module, as of the dispatch addition) also implements generic dispatch
 * (DispatchService / NetworkDispatchController) for RESIDENCE, HOSPITAL and COMMUNITY only.
 * EMERGENCY dispatch is NOT implemented here — blocked pending open decisions D1/D3
 * (Stage 1 Design Blueprint). TRANSIT remains read-only via Service Catalog/Service Area.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PublicOrganizationEntity,
      PublicOrganizationMemberEntity,
      PublicProviderEntity,
      PublicProviderVerificationEntity,
      PublicServiceTypeEntity,
      PublicServiceAreaEntity,
      PublicAuditLogEntity,
      PublicServiceRequestEntity,
      PublicAssignmentEntity,
      PublicShuttleRouteEntity,
      PublicShuttleStopEntity,
      PublicEmergencyHandoffLogEntity,
      PublicVehicleEntity,
      PublicVehicleDocumentEntity,
    ]),
  ],
  controllers: [
    NetworkOrganizationController,
    NetworkProviderController,
    NetworkServiceCatalogController,
    NetworkServiceAreaController,
    NetworkAuditController,
    NetworkDispatchController,
    NetworkEmergencyController,
    NetworkOrgAuthController,
    NetworkOrgController,
    NetworkPlatformFlagsController,
    NetworkCitizenShuttleController,
    NetworkProviderAuthController,
    NetworkProviderPortalController,
  ],
  providers: [
    {
      provide: 'PUBLIC_PLATFORM_REDIS',
      useFactory: () => {
        const client = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        }).on('error', () => {});
        // See fair-queue.service.ts: avoid rejecting the first command while lazily connecting.
        if (process.env.NODE_ENV === 'production') client.connect().catch(() => {});
        return client;
      },
    },
    PublicPlatformMigrationService,
    PublicAuditService,
    OrganizationRegistryService,
    ProviderRegistryService,
    ProviderVerificationService,
    ServiceCatalogService,
    ServiceAreaService,
    DispatchService,
    TenantRlsService,
    NetworkEnabledGuard,
    NetworkJwtFamilyGuard,
    TenantGuard,
    OrgRolesGuard,
    EmergencyHandoffService,
    OrgPortalService,
    PublicOfferExpiryWorker,
    CitizenShuttleService,
    ProviderPortalService,
    PublicScheduledAndRetentionWorker,
    PublicNetworkGateway,
    PublicShuttleDispatchEngine,
  ],
  exports: [
    'PUBLIC_PLATFORM_REDIS',
    PublicAuditService,
    OrganizationRegistryService,
    ProviderRegistryService,
    ProviderVerificationService,
    ServiceCatalogService,
    ServiceAreaService,
    DispatchService,
    TenantRlsService,
    NetworkEnabledGuard,
    NetworkJwtFamilyGuard,
    TenantGuard,
    OrgRolesGuard,
    EmergencyHandoffService,
    OrgPortalService,
    PublicOfferExpiryWorker,
    CitizenShuttleService,
    ProviderPortalService,
    PublicScheduledAndRetentionWorker,
    PublicNetworkGateway,
    PublicShuttleDispatchEngine,
  ],
})
export class PublicPlatformModule {}
