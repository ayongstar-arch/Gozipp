import { Module } from '@nestjs/common';
import { PublicPlatformModule } from '../public-platform/public-platform.module';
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
  imports: [PublicPlatformModule],
  controllers: [
    DisasterCitizenController,
    DisasterProviderController,
    DisasterAdminController,
  ],
  providers: [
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
