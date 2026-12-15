import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsBoolean,
  IsArray,
  ValidateNested,
  ArrayMaxSize,
  ArrayMinSize,
  IsISO8601,
  IsInt,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * A single GPS point uploaded by the driver app (Mobile doc 06 data contract).
 * `speed` is metres/second, `accuracy` is metres.
 */
export class LocationPointDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng: number;

  @IsOptional()
  @IsNumber()
  accuracy?: number;

  @IsOptional()
  @IsNumber()
  speed?: number;

  @IsOptional()
  @IsNumber()
  heading?: number;

  @IsISO8601()
  timestamp: string;

  @IsOptional()
  @IsBoolean()
  isMock?: boolean;

  @IsInt()
  @Min(0)
  seq: number;
}

/**
 * Batch of 1..50 GPS points. `batchId` + `seq` form the idempotency key.
 */
export class LocationBatchDto {
  @IsString()
  @IsNotEmpty()
  batchId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LocationPointDto)
  points: LocationPointDto[];
}

/**
 * Query for nearby traffic segments. Coords + radius (metres).
 */
export class TrafficQueryDto {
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

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(50000)
  radius?: number;
}

/**
 * Query for the traffic-aware (display-only) ETA.
 * Matching the endpoint, the result never feeds fare/meter.
 */
export class TrafficEtaQueryDto {
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  originLat: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  originLng: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  destLat: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  destLng: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(600)
  freeFlowMins?: number;
}
