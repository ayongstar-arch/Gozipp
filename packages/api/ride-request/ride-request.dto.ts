import {
  IsString,
  IsOptional,
  IsBoolean,
  IsUUID,
  IsArray,
  ArrayMinSize,
  MaxLength,
  IsNumber,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Waypoint for a ride request (exactly 2: pickup → destination). */
export class RideWaypointDto {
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

/** Request for fare estimation or ride booking. */
export class RideRequestDto {
  @IsUUID()
  idempotencyKey: string;

  @IsString()
  @IsOptional()
  serviceType?: 'MOTO' | 'TAXI';

  @IsArray()
  @ArrayMinSize(2)
  @MaxLength(2)
  @Type(() => RideWaypointDto)
  waypoints: RideWaypointDto[];

  /** Optional: additional config for TAXI matching (progressive radii etc.). */
  @IsOptional()
  @IsBoolean()
  includeTraffic?: boolean;
}
