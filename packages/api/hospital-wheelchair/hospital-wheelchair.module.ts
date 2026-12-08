import { Module } from '@nestjs/common';
import { PublicPlatformModule } from '../public-platform/public-platform.module';
import { HospitalWheelchairMigrationService } from './hospital-wheelchair-migration.service';
import { HospitalActiveStaffGuard } from './hospital-active-staff.guard';
import { HospitalTopologyService } from './hospital-topology.service';
import { HospitalAssetService } from './hospital-asset.service';
import { HospitalStaffService } from './hospital-staff.service';
import { HospitalLifecycleService } from './hospital-lifecycle.service';
import { HospitalDispatchService } from './hospital-dispatch.service';
import { HospitalOfferExpiryAndRetentionWorker } from './hospital-workers.service';
import { HospitalPublicController } from './hospital-public.controller';
import { HospitalStaffController } from './hospital-staff.controller';
import { HospitalSupervisorController } from './hospital-supervisor.controller';
import { HospitalAdminController } from './hospital-admin.controller';

/**
 * GOZIPP Hospital Wheelchair Service R1.0 — Additive Extension on PublicPlatformModule.
 * Never alters commercial MOTO/TAXI entities, FairQueueService, or win:* Redis keys.
 */
@Module({
  imports: [PublicPlatformModule],
  controllers: [
    HospitalPublicController,
    HospitalStaffController,
    HospitalSupervisorController,
    HospitalAdminController,
  ],
  providers: [
    HospitalWheelchairMigrationService,
    HospitalActiveStaffGuard,
    HospitalTopologyService,
    HospitalAssetService,
    HospitalStaffService,
    HospitalLifecycleService,
    HospitalDispatchService,
    HospitalOfferExpiryAndRetentionWorker,
  ],
  exports: [
    HospitalTopologyService,
    HospitalAssetService,
    HospitalStaffService,
    HospitalLifecycleService,
    HospitalDispatchService,
    HospitalOfferExpiryAndRetentionWorker,
  ],
})
export class HospitalWheelchairModule {}
