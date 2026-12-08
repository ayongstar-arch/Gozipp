import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';

export class SetNetworkFeatureFlagsDto {
  @IsBoolean()
  networkPublicEnabled: boolean;
}

export class ProvisionOrgPortalMemberDto {
  @IsString()
  @Matches(/^[a-zA-Z0-9._-]{4,80}$/)
  username: string;

  @IsString()
  @MinLength(10)
  password: string;

  @IsString()
  @IsNotEmpty()
  displayName: string;

  @IsString()
  @Matches(/^0[0-9]{8,9}$/)
  phone: string;

  @IsOptional()
  @IsIn(['ORG_ADMIN', 'ORG_DISPATCHER', 'ORG_VIEWER'])
  orgRole?: 'ORG_ADMIN' | 'ORG_DISPATCHER' | 'ORG_VIEWER';
}

export class OrgLoginDto {
  @IsString()
  @IsNotEmpty()
  username: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}

export class OrgMfaDto {
  @IsString()
  @IsNotEmpty()
  token: string;

  @IsString()
  @Matches(/^\d{6}$/)
  code: string;
}

export class CreateShuttleRouteDto {
  @IsUUID()
  serviceAreaId: string;

  @IsString()
  @Matches(/^[A-Z0-9_-]{2,30}$/i)
  code: string;

  @IsString()
  @IsNotEmpty()
  nameTh: string;

  @IsOptional()
  @IsString()
  nameEn?: string;

  @IsOptional()
  @IsIn(['FIXED_LOOP', 'POINT_TO_POINT', 'FLEX_ZONE'])
  routeMode?: 'FIXED_LOOP' | 'POINT_TO_POINT' | 'FLEX_ZONE';

  @IsOptional()
  @IsInt()
  @Min(3)
  @Max(240)
  headwayMins?: number;
}

export class CreateShuttleStopDto {
  @IsInt()
  @Min(1)
  stopSequence: number;

  @IsString()
  @IsNotEmpty()
  nameTh: string;

  @IsOptional()
  @IsString()
  nameEn?: string;

  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;

  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(500)
  geofenceRadiusM?: number;

  @IsOptional()
  @IsBoolean()
  isAccessible?: boolean;
}

export class Emergency1669HandoffDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50000)
  accuracyMeters?: number;

  @IsOptional()
  @IsString()
  resolvedAddress?: string;
}

export class CreateOrgProviderDto {
  @IsString()
  @IsNotEmpty()
  displayName: string;

  @IsString()
  @Matches(/^0[0-9]{8,9}$/)
  phone: string;

  @IsOptional()
  @IsIn(['ORGANIZATION', 'FLEET_OPERATOR'])
  category?: 'ORGANIZATION' | 'FLEET_OPERATOR';
}

export class ReviewCitizenMembershipDto {
  @IsIn(['APPROVED', 'REVOKED'])
  decision: 'APPROVED' | 'REVOKED';
}

export class CreateOrgVehicleDto {
  @IsString()
  @IsNotEmpty()
  plate: string;

  @IsOptional()
  @IsIn(['EV_GOLF_SHUTTLE', 'VAN', 'MINIBUS', 'SEDAN', 'WHEELCHAIR_VAN'])
  vehicleType?: 'EV_GOLF_SHUTTLE' | 'VAN' | 'MINIBUS' | 'SEDAN' | 'WHEELCHAIR_VAN';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  seatCapacity?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  wheelchairSlots?: number;

  @IsOptional()
  @IsDateString()
  insuranceExpiryDate?: string;

  @IsOptional()
  @IsUUID()
  assignedProviderId?: string;
}

export class VerifyOrgVehicleDto {
  @IsIn(['VERIFIED', 'SUSPENDED'])
  decision: 'VERIFIED' | 'SUSPENDED';

  @IsOptional()
  @IsDateString()
  insuranceExpiryDate?: string;

  @IsOptional()
  @IsString()
  docType?: string;

  @IsOptional()
  @IsString()
  fileUrl?: string;
}

export class CreateOrgServiceAreaDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsLatitude()
  centerLat: number;

  @IsLongitude()
  centerLng: number;

  @IsOptional()
  @IsNumber()
  @Min(50)
  @Max(50000)
  radiusM?: number;

  @IsOptional()
  @IsArray()
  polygonCoordinates?: number[][];

  @IsOptional()
  @IsUUID()
  serviceTypeId?: string;
}

export class UpdateOrgServiceAreaDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsNumber()
  @Min(50)
  @Max(50000)
  radiusM?: number;

  @IsOptional()
  @IsArray()
  polygonCoordinates?: number[][];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ManualAssignRequestDto {
  @IsUUID()
  providerId: string;

  @IsOptional()
  @IsUUID()
  vehicleId?: string;
}

export class OrgCancelRequestDto {
  @IsOptional()
  @IsString()
  reason?: string;
}
