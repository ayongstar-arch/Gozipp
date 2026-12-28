import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { MapService } from './map.service';

/**
 * Cached Geocoding Gateway (0 THB, Nominatim Usage-Policy safe).
 * Routes:
 *   GET /api/v1/map/search?q=...&limit=6
 *   GET /api/v1/map/reverse?lat=...&lng=...
 */
@Controller('map')
export class MapController {
  constructor(private readonly mapService: MapService) {}

  @Get('search')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async search(@Query('q') q?: string, @Query('limit') limit?: string) {
    const results = await this.mapService.searchPlaces(q || '', limit ? parseInt(limit, 10) : 6);
    return { results };
  }

  @Get('reverse')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async reverse(@Query('lat') lat?: string, @Query('lng') lng?: string) {
    const latNum = Number(lat);
    const lngNum = Number(lng);
    if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) {
      throw new BadRequestException('lat and lng query parameters must be valid numbers');
    }
    return this.mapService.reverseGeocode(latNum, lngNum);
  }
}
