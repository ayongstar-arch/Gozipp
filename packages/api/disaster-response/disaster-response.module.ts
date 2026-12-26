import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PublicPlatformModule } from '../public-platform/public-platform.module';
import { PublicServiceRequestEntity } from '../public-platform/entities/public-service-request.entity';
import { PublicAssignmentEntity } from '../public-platform/entities/public-assignment.entity';
import { PublicProviderEntity } from '../public-platform/entities/public-provider.entity';
import { PublicDisasterAlertEntity } from './entities/public-disaster-alert.entity';
import { PublicHazardZoneEntity } from './entities/public-hazard-zone.entity';
import { PublicIncidentDetailsEntity } from './entities/public-incident-details.entity';
import { PublicProviderAvailabilityEntity } from './entities/public-provider-availability.entity';
import { PublicProviderCapabilityEntity } from './entities/public-provider-capability.entity';
import { PublicShelterEntity } from './entities/public-shelter.entity';
import { DisasterMigrationService } from './disaster-migration.service';
import { DisasterIncidentService } from './disaster-incident.service';
import { DisasterAvailabilityService } from './disaster-availability.service';
import { DisasterCapabilityService } from './disaster-capability.service';
import { DisasterDispatchService } from './disaster-dispatch.service';
import { DisasterAlertService } from './disaster-alert.service';
import { DisasterHazardService } from './disaster-hazard.service';
import { DisasterLocationService } from './disaster-location.service';
import { DisasterMapService } from './disaster-map.service';
import { DisasterNotifyService } from './disaster-notify.service';
import { DisasterInboxService } from './disaster-inbox.service';
import { DisasterPushService } from './disaster-push.service';
import { DisasterRetentionService } from './disaster-retention.service';
import { DisasterSafetyGateService } from './disaster-safety-gate.service';
import { DisasterResponseGateway } from './disaster-response.gateway';

import { DisasterCitizenController } from './disaster-citizen.controller';
import { DisasterProviderController } from './disaster-provider.controller';
import { DisasterAdminController } from './disaster-admin.controller';

@Module({
  imports: [
    PublicPlatformModule,
    TypeOrmModule.forFeature([
      PublicDisasterAlertEntity,
      PublicHazardZoneEntity,
      PublicIncidentDetailsEntity,
      PublicProviderAvailabilityEntity,
      PublicProviderCapabilityEntity,
      PublicShelterEntity,
      PublicServiceRequestEntity,
      PublicAssignmentEntity,
      PublicProviderEntity,
    ]),
  ],
  controllers: [
    DisasterCitizenController,
    DisasterProviderController,
    DisasterAdminController,
  ],
  providers: [
    DisasterMigrationService,
    DisasterIncidentService,
    DisasterAvailabilityService,
    DisasterCapabilityService,
    DisasterDispatchService,
    DisasterAlertService,
    DisasterHazardService,
    DisasterLocationService,
    DisasterMapService,
    DisasterNotifyService,
    DisasterInboxService,
    DisasterPushService,
    DisasterRetentionService,
    DisasterSafetyGateService,
    DisasterResponseGateway,
  ],
  exports: [
    DisasterIncidentService,
    DisasterAvailabilityService,
    DisasterCapabilityService,
    DisasterDispatchService,
    DisasterAlertService,
    DisasterHazardService,
    DisasterLocationService,
    DisasterMapService,
    DisasterNotifyService,
    DisasterRetentionService,
    DisasterSafetyGateService,
  ],
})
export class DisasterResponseModule {}
