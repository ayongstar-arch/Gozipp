import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import {
  ALERT_CATEGORIES,
  ALERT_CONFIDENCE,
  ALERT_PUBLISHER_KINDS,
  AVAILABILITY_STATES,
  CAPABILITIES,
  HAZARD_KINDS,
  HAZARD_SOURCE_KINDS,
  INCIDENT_CATEGORIES,
  PRIORITIES,
  SHELTER_KINDS,
  SHELTER_STATUSES,
} from './disaster-response.constants';

const VERIFIED_SOURCES = ['PHONE_CALL', 'FIELD_TEAM', 'SHELTER_CHECKIN', 'WALK_IN'] as const;
const PROGRESS_STATUSES = ['EN_ROUTE', 'ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'ABORTED'] as const;
const CLOSE_OUTCOMES = ['RESOLVED', 'UNABLE_TO_COMPLETE'] as const;

/** DAR §5.3 — only what the reporter can answer under pressure is required. */
export class CreateIncidentDto {
  @IsIn(INCIDENT_CATEGORIES as unknown as string[])
  category: string;

  @IsString() @IsNotEmpty() @Length(9, 20)
  requesterPhone: string;

  @IsNumber() @Min(-90) @Max(90) @IsOptional()
  lat?: number;

  @IsNumber() @Min(-180) @Max(180) @IsOptional()
  lng?: number;

  @IsString() @IsOptional() @Length(0, 2000)
  needDescription?: string;

  @IsString() @IsOptional() @Length(0, 500)
  addressText?: string;

  @IsInt() @Min(0) @Max(10000) @IsOptional()
  affectedCount?: number;

  @IsInt() @Min(0) @Max(1000) @IsOptional()
  vulnerableElderly?: number;

  @IsInt() @Min(0) @Max(1000) @IsOptional()
  vulnerableChildren?: number;

  @IsInt() @Min(0) @Max(1000) @IsOptional()
  vulnerableDisabled?: number;

  @IsInt() @Min(0) @Max(1000) @IsOptional()
  vulnerableMedical?: number;

  @IsBoolean() @IsOptional()
  reporterIsVictim?: boolean;

  @IsString() @IsOptional() @Length(0, 120)
  reporterName?: string;

  @IsInt() @Min(0) @Max(500) @IsOptional()
  floodDepthCm?: number;

  @IsIn(PRIORITIES as unknown as string[]) @IsOptional()
  priority?: string;

  /** Client-generated idempotency key: a retry returns the original incident. */
  @IsUUID() @IsOptional()
  clientRequestId?: string;

  /** DAR §13 — recorded on the incident; no separate consent ledger is created. */
  @IsBoolean()
  termsAccepted: boolean;
}

export class VerifyIncidentDto {
  @IsIn(VERIFIED_SOURCES as unknown as string[])
  verifiedSource: string;

  @IsIn(PRIORITIES as unknown as string[]) @IsOptional()
  priority?: string;

  @IsString() @IsOptional() @Length(0, 500)
  note?: string;
}

export class ReferIncidentDto {
  @IsString() @IsNotEmpty() @Length(2, 160)
  referredTo: string;

  @IsString() @IsNotEmpty() @Length(5, 500)
  reason: string;
}

export class CloseIncidentDto {
  @IsIn(CLOSE_OUTCOMES as unknown as string[])
  outcome: string;

  /** DAR §16 — proof of the outcome, not merely "request closed". */
  @IsString() @IsNotEmpty() @Length(5, 1000)
  proofNote: string;
}

export class AssignIncidentDto {
  @IsUUID()
  providerId: string;

  /** DAR §7.3 — required only when the dispatcher picks a team the engine did not rank first. */
  @IsString() @IsOptional() @Length(10, 500)
  overrideReason?: string;
}

export class DeclineOfferDto {
  @IsString() @IsNotEmpty() @Length(3, 300)
  reason: string;
}

export class AssignmentProgressDto {
  @IsIn(PROGRESS_STATUSES as unknown as string[])
  status: string;

  @IsString() @IsOptional() @Length(0, 300)
  note?: string;
}

export class SetAvailabilityDto {
  @IsIn(AVAILABILITY_STATES as unknown as string[])
  status: string;

  @IsString() @IsOptional() @Length(0, 300)
  reason?: string;

  @IsNumber() @Min(-90) @Max(90) @IsOptional()
  lat?: number;

  @IsNumber() @Min(-180) @Max(180) @IsOptional()
  lng?: number;
}

export class CreateAlertDto {
  @IsIn(ALERT_CATEGORIES as unknown as string[])
  category: string;

  @IsString() @IsNotEmpty() @Length(3, 200)
  title: string;

  @IsString() @IsNotEmpty() @Length(3, 5000)
  body: string;

  @IsString() @IsOptional() @Length(0, 160)
  sourceName?: string;

  @IsString() @IsOptional() @Length(0, 500)
  sourceUrl?: string;

  @IsIn(ALERT_PUBLISHER_KINDS as unknown as string[])
  publisherKind: string;

  @IsIn(ALERT_CONFIDENCE as unknown as string[])
  confidence: string;

  @IsISO8601() @IsOptional()
  expiresAt?: string;

  @IsISO8601() @IsOptional()
  reviewDueAt?: string;

  @IsBoolean() @IsOptional()
  isPublic?: boolean;

  @IsUUID() @IsOptional()
  organizationId?: string;
}

export class CreateShelterDto {
  @IsIn(SHELTER_KINDS as unknown as string[])
  kind: string;

  @IsString() @IsNotEmpty() @Length(2, 160)
  name: string;

  @IsNumber() @Min(-90) @Max(90)
  lat: number;

  @IsNumber() @Min(-180) @Max(180)
  lng: number;

  @IsString() @IsOptional() @Length(0, 500)
  addressText?: string;

  @IsInt() @Min(0) @Max(100000) @IsOptional()
  capacity?: number;

  @IsInt() @Min(0) @Max(100000) @IsOptional()
  occupancy?: number;

  @IsIn(SHELTER_STATUSES as unknown as string[]) @IsOptional()
  status?: string;

  @IsString() @IsOptional() @Length(0, 20)
  contactPhone?: string;

  @IsString() @IsOptional() @Length(0, 160)
  sourceName?: string;

  @IsUUID() @IsOptional()
  organizationId?: string;
}

export class CreateHazardZoneDto {
  @IsIn(HAZARD_KINDS as unknown as string[])
  kind: string;

  @IsNumber() @Min(-90) @Max(90)
  lat: number;

  @IsNumber() @Min(-180) @Max(180)
  lng: number;

  /** Radius in metres; a polygon may be supplied instead through the GIS job later. */
  @IsInt() @Min(25) @Max(50000)
  radiusMeters: number;

  @IsInt() @Min(1) @Max(3) @IsOptional()
  severity?: number;

  @IsBoolean() @IsOptional()
  passable?: boolean;

  @IsString() @IsNotEmpty() @Length(2, 160)
  sourceName: string;

  @IsIn(HAZARD_SOURCE_KINDS as unknown as string[])
  sourceKind: string;

  @IsIn(ALERT_CONFIDENCE as unknown as string[]) @IsOptional()
  confidence?: string;

  @IsISO8601() @IsOptional()
  expiresAt?: string;
}

export class UpsertCapabilityDto {
  @IsIn(CAPABILITIES as unknown as string[])
  capability: string;

  @IsString() @IsOptional() @Length(0, 500)
  certificateRef?: string;

  @IsISO8601() @IsOptional()
  issuedAt?: string;

  @IsISO8601() @IsOptional()
  expiresAt?: string;

  @IsIn(['PENDING', 'ACTIVE', 'EXPIRED', 'REVOKED']) @IsOptional()
  status?: string;
}

export class RevokeCapabilityDto {
  @IsString() @IsNotEmpty() @Length(5, 300)
  reason: string;
}

export class IncidentListQueryDto {
  @IsIn(INCIDENT_CATEGORIES as unknown as string[]) @IsOptional()
  category?: string;

  @IsIn(PRIORITIES as unknown as string[]) @IsOptional()
  priority?: string;

  @IsString() @IsOptional()
  state?: string;

  @IsIn(['asc', 'desc']) @IsOptional()
  order?: string;
}

export class AlertListQueryDto {
  @IsIn(ALERT_CATEGORIES as unknown as string[]) @IsOptional()
  category?: string;

  @IsArray() @IsOptional()
  ids?: string[];

  @IsInt() @Min(1) @Max(200) @IsOptional()
  limit?: number;
}

/** Dispatcher update of a shelter/relief point: new state and, when known, live occupancy. */
export class UpdateShelterStatusDto {
  @IsIn(SHELTER_STATUSES as unknown as string[])
  status: string;

  @IsInt() @Min(0) @Max(100000) @IsOptional()
  occupancy?: number;
}
