import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  HOSPITAL_ASSET_STATUSES,
  HOSPITAL_CHANNELS,
  HOSPITAL_OFFER_DECISIONS,
  HOSPITAL_PRIORITIES,
  HOSPITAL_REQUEST_STATUSES,
  HOSPITAL_SERVICE_MODES,
  HOSPITAL_STAFF_ROLES,
  HOSPITAL_STAFF_STATUSES,
  HOSPITAL_WHEELCHAIR_TYPES,
  HospitalAssetStatus,
  HospitalChannel,
  HospitalOfferDecision,
  HospitalPriority,
  HospitalRequestStatus,
  HospitalServiceMode,
  HospitalStaffRole,
  HospitalStaffStatus,
  HospitalWheelchairType,
} from './hospital-wheelchair.constants';

export class CreateHospitalBuildingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;
}

export class CreateHospitalFloorDto {
  @IsUUID()
  buildingId!: string;

  @IsInt()
  @Min(-10)
  @Max(200)
  floorNumber!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label!: string;
}

export class CreateHospitalZoneDto {
  @IsUUID()
  buildingId!: string;

  @IsUUID()
  floorId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  zoneCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(30)
  @Max(3600)
  slaTargetSeconds?: number;
}

export class CreateHospitalPickupPointDto {
  @IsUUID()
  zoneId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  pointCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  label!: string;

  @IsOptional()
  @IsBoolean()
  isDestinationAllowed?: boolean;
}

export class CreateHospitalStaffDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  employeeCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  displayName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  phone!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  department!: string;

  @IsOptional()
  @IsEnum(HOSPITAL_STAFF_ROLES)
  hospitalRole?: HospitalStaffRole;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  assignedZoneIds?: string[];

  @IsOptional()
  @IsArray()
  @IsEnum(HOSPITAL_SERVICE_MODES, { each: true })
  certifiedAssistanceTypes?: HospitalServiceMode[];

  @IsOptional()
  @IsBoolean()
  activateImmediately?: boolean;
}

export class UpdateHospitalStaffStatusDto {
  @IsEnum(HOSPITAL_STAFF_STATUSES)
  status!: HospitalStaffStatus;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class InviteHospitalStaffDto {
  @IsOptional()
  @IsBoolean()
  activateAccount?: boolean;
}

export class StaffPresenceDto {
  @IsBoolean()
  isOnline!: boolean;

  @IsOptional()
  @IsUUID()
  currentZoneId?: string;

  @IsOptional()
  @IsUUID()
  boundAssetId?: string;
}

export class RespondHospitalOfferDto {
  @IsEnum(HOSPITAL_OFFER_DECISIONS)
  decision!: HospitalOfferDecision;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class TransitionHospitalRequestDto {
  @IsEnum(HOSPITAL_REQUEST_STATUSES)
  toStatus!: HospitalRequestStatus;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class CreateWheelchairAssetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  assetCode!: string;

  @IsOptional()
  @IsEnum(HOSPITAL_WHEELCHAIR_TYPES)
  wheelchairType?: HospitalWheelchairType;

  @IsOptional()
  @IsUUID()
  homeZoneId?: string;
}

export class UpdateWheelchairAssetStatusDto {
  @IsEnum(HOSPITAL_ASSET_STATUSES)
  status!: HospitalAssetStatus;

  @IsOptional()
  @IsUUID()
  currentZoneId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class CreatePublicWheelchairRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  qrToken!: string;

  @IsEnum(HOSPITAL_SERVICE_MODES)
  serviceMode!: HospitalServiceMode;

  @IsOptional()
  @IsUUID()
  destinationPointId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  destinationLabel?: string;

  @IsOptional()
  @IsEnum(HOSPITAL_WHEELCHAIR_TYPES)
  requestedWheelchairType?: HospitalWheelchairType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  patientDisplayLabel!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  patientPhone?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mobilityFlags?: string[];

  @IsOptional()
  @IsEnum(HOSPITAL_CHANNELS)
  requesterChannel?: HospitalChannel;
}

export class CancelPublicWheelchairRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class CreateSupervisorAssistedRequestDto {
  @IsUUID()
  pickupPointId!: string;

  @IsOptional()
  @IsUUID()
  destinationPointId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  destinationLabel?: string;

  @IsEnum(HOSPITAL_SERVICE_MODES)
  serviceMode!: HospitalServiceMode;

  @IsOptional()
  @IsEnum(HOSPITAL_PRIORITIES)
  priority?: HospitalPriority;

  @IsOptional()
  @IsEnum(HOSPITAL_WHEELCHAIR_TYPES)
  requestedWheelchairType?: HospitalWheelchairType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  patientDisplayLabel!: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  patientPhone?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mobilityFlags?: string[];
}

export class SupervisorManualAssignDto {
  @IsUUID()
  staffId!: string;

  @IsOptional()
  @IsUUID()
  assetId?: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(300)
  reason!: string;
}

export class SupervisorCancelRequestDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(300)
  reason!: string;
}
