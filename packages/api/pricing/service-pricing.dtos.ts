import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export type PolicyScope = 'MOTO_PRICING' | 'TAXI_PRICING' | 'PUBLIC_PRICING';
export type EditablePolicyScope = 'MOTO_PRICING' | 'TAXI_PRICING';
export type ChargeTrigger =
  | 'ON_DRIVER_ACCEPT'
  | 'ON_TRIP_COMPLETED'
  | 'HOLD_ON_ACCEPT_SETTLE_ON_COMPLETE';
export type CancelRefundRule =
  | 'NO_DEDUCTION'
  | 'REFUND_BEFORE_ARRIVAL'
  | 'ALWAYS_REFUND';

export class CreatePricingDraftDto {
  @IsOptional()
  @IsString()
  serviceZoneId?: string | null;

  @IsBoolean()
  feeCollectionEnabled: boolean;

  @IsInt()
  @Min(0)
  @Max(500)
  feePointsPerTrip: number;

  @IsOptional()
  @IsString()
  pointUnitLabel?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(30)
  driverCommissionPct?: number;

  @IsOptional()
  @IsBoolean()
  promoFreeEnabled?: boolean;

  @IsOptional()
  @IsDateString()
  promoStartsAt?: string | null;

  @IsOptional()
  @IsDateString()
  promoEndsAt?: string | null;

  @IsIn(['ON_DRIVER_ACCEPT', 'ON_TRIP_COMPLETED', 'HOLD_ON_ACCEPT_SETTLE_ON_COMPLETE'])
  chargeTrigger: ChargeTrigger;

  @IsIn(['NO_DEDUCTION', 'REFUND_BEFORE_ARRIVAL', 'ALWAYS_REFUND'])
  cancelRefundRule: CancelRefundRule;

  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string | null;

  @IsOptional()
  @IsString()
  changeSummary?: string;
}

export class SubmitPricingDraftDto {
  @IsString()
  @IsNotEmpty()
  requestReason: string;
}

export class PricingSchedulePhaseDto {
  @IsInt()
  @Min(1)
  @Max(20)
  phaseOrder: number;

  @IsString()
  @IsNotEmpty()
  phaseName: string;

  @IsInt()
  @Min(0)
  @Max(500)
  feePointsPerTrip: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(30)
  driverCommissionPct?: number;

  @IsDateString()
  startsAt: string;

  @IsOptional()
  @IsDateString()
  endsAt?: string | null;
}

export class CreatePhasedScheduleDto {
  @IsOptional()
  @IsString()
  serviceZoneId?: string | null;

  @IsString()
  @IsNotEmpty()
  requestReason: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PricingSchedulePhaseDto)
  phases: PricingSchedulePhaseDto[];
}

export class DecidePricingApprovalDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision: 'APPROVED' | 'REJECTED';

  @IsString()
  @IsNotEmpty()
  reviewNote: string;
}

export class SimulatePricingDto {
  @IsIn(['MOTO', 'TAXI', 'PUBLIC', 'MOTO_PRICING', 'TAXI_PRICING', 'PUBLIC_PRICING'])
  serviceType: string;

  @IsOptional()
  @IsString()
  serviceZoneId?: string | null;

  @IsOptional()
  @IsDateString()
  at?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  promoDiscountPoints?: number;
}
