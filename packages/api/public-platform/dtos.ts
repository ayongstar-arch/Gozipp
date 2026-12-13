import { IsString, IsNotEmpty, IsOptional, IsEnum, IsUUID, IsArray, IsNumber, Min, Max, Length } from 'class-validator';

export const ORG_DOMAINS = ['EMERGENCY', 'HOSPITAL', 'RESIDENCE', 'COMMUNITY', 'TRANSIT', 'OTHER'] as const;
export const PROVIDER_CATEGORIES = ['INDIVIDUAL', 'ORGANIZATION', 'FLEET_OPERATOR', 'PUBLIC_AGENCY'] as const;
export const VERIFICATION_TYPES = ['IDENTITY', 'ORGANIZATION', 'VEHICLE', 'DRIVER_QUALIFICATION', 'SERVICE_ELIGIBILITY', 'SERVICE_AREA'] as const;
export const SERVICE_DOMAINS = ['EMERGENCY', 'HOSPITAL', 'RESIDENCE', 'COMMUNITY', 'TRANSIT', 'DISASTER'] as const;

export class CreateOrganizationDto {
  @IsString() @IsNotEmpty() @Length(2, 200)
  name: string;

  @IsEnum(ORG_DOMAINS)
  @IsOptional()
  primaryDomain?: string;

  @IsString() @IsOptional() @Length(0, 150)
  contactName?: string;

  @IsString() @IsOptional() @Length(0, 20)
  contactPhone?: string;

  @IsString() @IsOptional() @Length(0, 150)
  contactEmail?: string;

  @IsString() @IsOptional()
  notes?: string;
}

export class UpdateOrganizationStatusDto {
  @IsEnum(['ACTIVE', 'SUSPENDED', 'REVOKED'])
  status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

  @IsString() @IsOptional()
  reason?: string;
}

export class AddOrganizationMemberDto {
  @IsString() @IsNotEmpty() @Length(2, 150)
  displayName: string;

  @IsString() @IsNotEmpty() @Length(9, 20)
  phone: string;

  @IsEnum(['ORG_ADMIN', 'DISPATCHER', 'STAFF'])
  @IsOptional()
  roleInOrg?: string;

  @IsUUID() @IsOptional()
  linkedAdminId?: string;

  @IsUUID() @IsOptional()
  linkedPassengerId?: string;
}

export class RegisterProviderDto {
  @IsEnum(PROVIDER_CATEGORIES)
  category: string;

  @IsString() @IsNotEmpty() @Length(2, 150)
  displayName: string;

  @IsString() @IsNotEmpty() @Length(9, 20)
  phone: string;

  @IsUUID() @IsOptional()
  organizationId?: string;

  @IsUUID() @IsOptional()
  linkedDriverId?: string;
}

export class SubmitVerificationDto {
  @IsEnum(VERIFICATION_TYPES)
  verificationType: string;

  @IsString() @IsOptional()
  notes?: string;
}

export class ReviewVerificationDto {
  @IsEnum(['APPROVED', 'REJECTED'])
  decision: 'APPROVED' | 'REJECTED';

  @IsString() @IsOptional()
  notes?: string;
}

export class ActivateProviderDto {
  @IsArray()
  @IsEnum(SERVICE_DOMAINS, { each: true })
  eligibleDomains: string[];
}

export class CreateServiceTypeDto {
  @IsEnum(SERVICE_DOMAINS)
  domain: string;

  @IsString() @IsNotEmpty() @Length(2, 50)
  code: string;

  @IsString() @IsNotEmpty() @Length(2, 150)
  nameTh: string;

  @IsString() @IsNotEmpty() @Length(2, 150)
  nameEn: string;

  @IsArray() @IsOptional()
  @IsEnum(VERIFICATION_TYPES, { each: true })
  requiredVerificationTypes?: string[];
}

export class CreateServiceAreaDto {
  @IsString() @IsNotEmpty() @Length(2, 150)
  name: string;

  @IsUUID() @IsOptional()
  organizationId?: string;

  @IsUUID() @IsOptional()
  serviceTypeId?: string;

  @IsNumber() @Min(-90) @Max(90)
  centerLat: number;

  @IsNumber() @Min(-180) @Max(180)
  centerLng: number;

  @IsNumber() @Min(50) @Max(50000)
  @IsOptional()
  radiusM?: number;
}

export const DISPATCH_DOMAINS = ['RESIDENCE', 'HOSPITAL', 'COMMUNITY'] as const;

export class CreateServiceRequestDto {
  @IsEnum(DISPATCH_DOMAINS)
  domain: string;

  @IsUUID() @IsOptional()
  serviceTypeId?: string;

  @IsUUID() @IsOptional()
  organizationId?: string;

  @IsString() @IsNotEmpty() @Length(9, 20)
  requesterPhone: string;

  @IsNumber() @Min(-90) @Max(90) @IsOptional()
  pickupLat?: number;

  @IsNumber() @Min(-180) @Max(180) @IsOptional()
  pickupLng?: number;

  @IsString() @IsOptional()
  needDescription?: string;

  @IsString() @IsOptional()
  scheduledFor?: string;

  @IsEnum(['NORMAL', 'HIGH'])
  @IsOptional()
  urgency?: string;
}

export class AssignProviderDto {
  @IsUUID()
  providerId: string;
}

export class RespondToAssignmentDto {
  @IsEnum(['ACCEPT', 'DECLINE'])
  decision: 'ACCEPT' | 'DECLINE';
}

export class UpdateAssignmentProgressDto {
  @IsEnum(['EN_ROUTE', 'IN_PROGRESS', 'COMPLETED'])
  status: 'EN_ROUTE' | 'IN_PROGRESS' | 'COMPLETED';
}

export class CancelRequestDto {
  @IsString() @IsOptional()
  reason?: string;
}
