import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { PublicOrganizationEntity } from './entities/public-organization.entity';
import { PublicOrganizationMemberEntity } from './entities/public-organization-member.entity';
import { PublicProviderEntity } from './entities/public-provider.entity';
import { PublicProviderVerificationEntity } from './entities/public-provider-verification.entity';
import { PublicServiceTypeEntity } from './entities/public-service-type.entity';
import { PublicServiceAreaEntity } from './entities/public-service-area.entity';
import { PublicAuditLogEntity } from './entities/public-audit-log.entity';

import { PublicPlatformMigrationService } from './public-platform-migration.service';
import { PublicAuditService } from './public-audit.service';
import { OrganizationRegistryService } from './organization-registry.service';
import { ProviderRegistryService } from './provider-registry.service';
import { ProviderVerificationService } from './provider-verification.service';
import { ServiceCatalogService } from './service-catalog.service';
import { ServiceAreaService } from './service-area.service';

import { NetworkOrganizationController } from './organization.controller';
import { NetworkProviderController } from './provider.controller';
import { NetworkServiceCatalogController } from './service-catalog.controller';
import { NetworkServiceAreaController } from './service-area.controller';
import { NetworkAuditController } from './audit.controller';

/**
 * GOZIPP Public — Foundation modules (Stage 2 of the master prompt): Organization Registry,
 * Provider Registry, Verification Workflow, Service Catalog, Service Areas, Public Audit.
 *
 * Deliberately isolated from MOTO: no provider here is ever offered a MOTO/TAXI trip, and no
 * service here reads or writes FairQueueService, win:* Redis keys, trips, or the points wallet.
 * PublicDispatch, Emergency, Hospital, Residence, Community and Transit workflows are later
 * stages and are not implemented by this module.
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
    ]),
  ],
  controllers: [
    NetworkOrganizationController,
    NetworkProviderController,
    NetworkServiceCatalogController,
    NetworkServiceAreaController,
    NetworkAuditController,
  ],
  providers: [
    PublicPlatformMigrationService,
    PublicAuditService,
    OrganizationRegistryService,
    ProviderRegistryService,
    ProviderVerificationService,
    ServiceCatalogService,
    ServiceAreaService,
  ],
  exports: [PublicAuditService, OrganizationRegistryService, ProviderRegistryService, ProviderVerificationService, ServiceCatalogService, ServiceAreaService],
})
export class PublicPlatformModule {}
