import { Controller, Post, Get, Body, Query, Req, UseGuards } from '@nestjs/common';
import { TrafficService } from './traffic.service';
import { TrafficAggregationWorker } from './traffic-aggregation.worker';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { LocationBatchDto, TrafficQueryDto, TrafficEtaQueryDto } from './traffic.dto';
import { TrafficEtaService } from './traffic-eta.service';

/**
 * Driver GPS batch upload (Mobile doc 06/12 data contract).
 * Route: POST /api/v1/driver/location/batch
 */
@Controller('driver/location')
export class DriverLocationController {
  constructor(private readonly trafficService: TrafficService) {}

  @Post('batch')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('DRIVER')
  async batch(@Req() req: any, @Body() body: LocationBatchDto) {
    const driverId = req.user?.sub || req.user?.id;
    return this.trafficService.ingestBatch(driverId, body);
  }
}

/**
 * Read-only traffic segments for map overlay / ETA display.
 * Route: GET /api/v1/traffic/segments
 * Aggregated + anonymised only; never returns per-driver data.
 */
@Controller('traffic')
export class TrafficController {
  constructor(
    private readonly trafficService: TrafficService,
    private readonly trafficEtaService: TrafficEtaService,
    private readonly aggregationWorker: TrafficAggregationWorker,
  ) {}

  @Get('segments')
  async segments(@Query() query: TrafficQueryDto) {
    return this.trafficService.getSegments(query.lat, query.lng, query.radius);
  }

  /**
   * Traffic-aware ETA for display only (never pricing/meter).
   * Route: GET /api/v1/traffic/eta
   * Returns free-flow values when TRAFFIC_INTELLIGENCE_ENABLED is off.
   */
  @Get('eta')
  async eta(@Query() query: TrafficEtaQueryDto) {
    return this.trafficEtaService.estimate({
      originLat: query.originLat,
      originLng: query.originLng,
      destLat: query.destLat,
      destLng: query.destLng,
      freeFlowMins: query.freeFlowMins,
    });
  }

  /**
   * Manual aggregation trigger (ops/testing only). Runs one map-match + recompute pass.
   * Route: POST /api/v1/traffic/aggregate
   */
  @Post('aggregate')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('OPERATIONS')
  async aggregate() {
    return this.aggregationWorker.runOnce();
  }
}
