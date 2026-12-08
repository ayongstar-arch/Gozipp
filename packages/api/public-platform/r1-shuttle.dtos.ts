import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';

export class CreateCitizenShuttleRequestDto {
  @IsUUID()
  organizationId: string;

  @IsIn(['ON_DEMAND', 'SCHEDULED', 'STOP_PICKUP'])
  bookingMode: 'ON_DEMAND' | 'SCHEDULED' | 'STOP_PICKUP';

  @IsOptional()
  @IsUUID()
  routeId?: string;

  @IsOptional()
  @IsUUID()
  pickupStopId?: string;

  @IsLatitude()
  pickupLat: number;

  @IsLongitude()
  pickupLng: number;

  @IsOptional()
  @IsLatitude()
  dropoffLat?: number;

  @IsOptional()
  @IsLongitude()
  dropoffLng?: number;

  @IsOptional()
  @IsString()
  needDescription?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  passengerCount?: number;

  @IsOptional()
  @IsBoolean()
  mobilityAidNeeded?: boolean;

  @IsOptional()
  @IsDateString()
  scheduledFor?: string;

  @IsOptional()
  @IsBoolean()
  acceptShuttleTerms?: boolean;
}

export class CancelCitizenRequestDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

export class ProviderSetPinDto {
  @IsString()
  @Matches(/^0[0-9]{8,9}$/)
  phone: string;

  @IsString()
  @Matches(/^\d{6}$/)
  pin: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/)
  otp?: string;

  @IsOptional()
  @IsString()
  @MinLength(16)
  setupToken?: string;
}

export class ProviderLoginPinDto {
  @IsString()
  @Matches(/^0[0-9]{8,9}$/)
  phone: string;

  @IsString()
  @Matches(/^\d{6}$/)
  pin: string;
}

export class ProviderRequestOtpDto {
  @IsString()
  @Matches(/^0[0-9]{8,9}$/)
  phone: string;

  @IsOptional()
  @IsString()
  deviceId?: string;

  @IsOptional()
  @IsString()
  captchaToken?: string;
}

export class ProviderVerifyOtpDto {
  @IsString()
  @Matches(/^0[0-9]{8,9}$/)
  phone: string;

  @IsString()
  @Matches(/^\d{6}$/)
  otp: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/)
  newPin?: string;
}

export class ProviderRefreshTokenDto {
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

export class ProviderPushTokenDto {
  @IsString()
  @IsNotEmpty()
  token: string;
}

export class StartProviderShiftDto {
  @IsIn(['FIXED_ROUTE_RUN', 'ON_DEMAND_POOL'])
  shiftMode: 'FIXED_ROUTE_RUN' | 'ON_DEMAND_POOL';

  @IsOptional()
  @IsUUID()
  routeId?: string;

  @IsOptional()
  @IsUUID()
  vehicleId?: string;
}

export class ProviderLocationDto {
  @IsLatitude()
  lat: number;

  @IsLongitude()
  lng: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(360)
  heading?: number;

  @IsOptional()
  @IsUUID()
  routeId?: string;
}

export class RecordBoardingsDto {
  @IsInt()
  @Min(1)
  @Max(50)
  deltaCount: number;
}

export class JoinOrganizationMembershipDto {
  @IsUUID()
  organizationId: string;

  @IsString()
  @IsNotEmpty()
  unitOrHousehold: string;

  @IsOptional()
  @IsString()
  memberCode?: string;

  @IsBoolean()
  acceptMembershipConsent: boolean;
}
