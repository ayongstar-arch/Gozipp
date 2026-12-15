import { IsArray, IsBoolean, IsNumber, IsOptional, IsString, ArrayMaxSize, ArrayMinSize, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class RouteWaypointDto {
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng: number;
}

/**
 * Request for a routed polyline + display-only ETA.
 * Waypoints: exactly 2 (origin -> destination) or 3 (driver -> pickup -> destination).
 */
export class RouteRequestDto {
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => RouteWaypointDto)
  waypoints: RouteWaypointDto[];

  @IsOptional()
  @IsString()
  serviceType?: string;

  @IsOptional()
  @IsBoolean()
  includeTraffic?: boolean;
}
