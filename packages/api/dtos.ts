import { TOPUP_PACKAGE_IDS } from './payments/topup-packages';
import { MAX_DAYS_PER_REDEEM, MAX_TRIAL_DAYS, PASS_PACKAGE_LIMITS } from './payments/pass-packages';
import { IsString, IsNumber, IsNotEmpty, IsOptional, IsEnum, Min, Max, IsBoolean, IsDateString, IsArray, Matches, Length, MaxLength, IsIn, IsInt, IsUUID, NotEquals, IsEmail } from 'class-validator';
import { Transform } from 'class-transformer';
import { normalizeThaiMobileNumber } from './common/phone.util';

export type AuthProvider = 'OTP' | 'LINE' | 'GOOGLE';

export class SocialLoginDto {
  @IsString()
  accessToken: string; // Or ID Token

  @IsEnum(['LINE', 'GOOGLE'])
  provider: AuthProvider;

  @IsString()
  @IsOptional()
  userType?: 'PASSENGER' | 'DRIVER';
}

// --- Driver DTOs ---

export class DriverLoginDto {
  @IsString()
  @IsNotEmpty()
  phoneNumber: string;

  @IsString()
  @IsNotEmpty()
  pin: string; // Used as OTP in this flow
}

export class DriverRegisterDto {
  @IsString()
  @IsNotEmpty()
  phoneNumber: string;

  @IsString()
  @IsNotEmpty()
  fullName: string;

  @IsString()
  @IsNotEmpty()
  licensePlate: string;

  @IsString()
  @IsNotEmpty()
  inviteCode: string;

  @IsString()
  @IsOptional()
  profilePicUrl?: string; // New: Supports Profile Upload
}

export class UpdateDriverProfileDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsString()
  @IsNotEmpty()
  fullName: string;

  @IsString()
  @IsOptional()
  nickname?: string;

  @IsString()
  @IsOptional()
  lineId?: string;

  @IsString()
  @IsOptional()
  profilePicUrl?: string;
}

export class UpdateVestNumberDto {
  @IsString()
  vestNumber: string; // empty clears it
}

export class UploadDriverDocumentDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsString()
  @IsNotEmpty()
  type: string; // ID_CARD, LICENSE, VEHICLE_PHOTO, PLATE_NUMBER, SELFIE

  @IsString()
  @IsNotEmpty()
  url: string;
}

export class SaveDriverPreferencesDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsArray()
  @IsString({ each: true })
  zones: string[];

  @IsArray()
  @IsString({ each: true })
  shifts: string[];

  @IsArray()
  @IsString({ each: true })
  serviceTypes: string[];

  @IsBoolean()
  autoOnline: boolean;
}

export class SubmitTrainingDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsString()
  @IsNotEmpty()
  moduleId: string;
}

export class DriverOnlineDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsNumber()
  @Min(-90)
  @Max(90)
  lat: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng: number;
}

export class TripActionDto {
  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsString()
  @IsNotEmpty()
  tripId: string;
}

// --- Invite System DTOs ---

export type InviteType = 'STATION' | 'INDIVIDUAL' | 'TEMP';

export interface InviteCode {
  code: string;
  winId: string;
  type: InviteType;
  maxUses: number;
  usedCount: number;
  expiresAt: string; // ISO Date
  note?: string;
  createdBy: string;
  isActive: boolean;
}

export class CreateInviteCodeDto {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsString()
  @IsNotEmpty()
  winId: string;

  @IsEnum(['STATION', 'INDIVIDUAL', 'TEMP'])
  type: InviteType;

  @IsNumber()
  @Min(1)
  maxUses: number;

  @IsDateString()
  expiresAt: string;

  @IsString()
  @IsOptional()
  note?: string;
}

// --- Passenger DTOs ---

export class PassengerRequestOtpDto {
  @Transform(({ value }) => normalizeThaiMobileNumber(value) ?? value)
  @IsString()
  @IsNotEmpty()
  @Matches(/^0[689]\d{8}$/, { message: 'phoneNumber must be a valid Thai mobile number' })
  phoneNumber: string;

  /** Cloudflare Turnstile token; required when TURNSTILE_SECRET_KEY is set. */
  @IsOptional()
  @IsString()
  captchaToken?: string;

  @IsOptional()
  @IsString()
  @Length(8, 128)
  deviceId?: string;

  /** PDPA: user ticked "accept terms and privacy policy". Required for REGISTER. */
  @IsOptional()
  @IsBoolean()
  acceptTerms?: boolean;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;

  /** PDPA: driver consent for aggregated traffic analysis of location data. */
  @IsOptional()
  @IsBoolean()
  trafficAnalysisOptIn?: boolean;
}

export class PassengerVerifyOtpDto {
  @Transform(({ value }) => normalizeThaiMobileNumber(value) ?? value)
  @IsString()
  @IsNotEmpty()
  @Matches(/^0[689]\d{8}$/, { message: 'phoneNumber must be a valid Thai mobile number' })
  phoneNumber: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{6}$/, { message: 'otp must contain exactly 6 digits' })
  otp: string;

  /** Echo of otpRequestId returned by request-otp. */
  @IsOptional()
  @IsString()
  @Length(8, 64)
  otpRequestId?: string;
}

export class PassengerRegisterDto {
  /** Echo of otpRequestId returned by request-otp. */
  @IsOptional()
  @IsString()
  @Length(8, 64)
  otpRequestId?: string;

  @Transform(({ value }) => normalizeThaiMobileNumber(value) ?? value)
  @IsString()
  @IsNotEmpty()
  @Matches(/^0[689]\d{8}$/, { message: 'phoneNumber must be a valid Thai mobile number' })
  phoneNumber: string;

  @IsString()
  @IsNotEmpty()
  @Length(2, 200)
  name: string;

  @IsString()
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'otp must contain exactly 6 digits' })
  otp?: string;

  @IsString()
  @IsOptional()
  referralCode?: string; // Optional driver referral
}
export class FirebaseVerifyDto {
  /** PDPA consent; required when the phone has no account yet. */
  @IsOptional()
  @IsBoolean()
  acceptTerms?: boolean;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;

  /** PDPA: driver consent for aggregated traffic analysis of location data. */
  @IsOptional()
  @IsBoolean()
  trafficAnalysisOptIn?: boolean;

  @IsString()
  @IsNotEmpty()
  idToken: string;

  @Transform(({ value }) => normalizeThaiMobileNumber(value) ?? value)
  @IsString()
  @IsNotEmpty()
  @Matches(/^0[689]\d{8}$/, { message: 'phoneNumber must be a valid Thai mobile number' })
  phoneNumber: string;

  @IsString()
  @IsOptional()
  @Length(2, 200)
  name?: string;

  @IsEnum(['PASSENGER', 'DRIVER'])
  @IsOptional()
  role?: 'PASSENGER' | 'DRIVER';

  @IsString()
  @IsOptional()
  referralCode?: string;

  // Back-compat: web clients send purpose; ignored by Firebase flow.
  @IsString()
  @IsOptional()
  purpose?: string;
}

export class ChangePickupDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  /** The revision the passenger was looking at (0 before the first change). */
  @IsInt()
  @Min(0)
  revision: number;
}

export class RideRequestDto {
  /** Optional coupon code; validated on the server before the fee is set. */
  @IsOptional()
  @IsString()
  @Length(2, 40)
  promoCode?: string;

  @Transform(({ value }) => (value && typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined))
  @IsString()
  @IsOptional()
  passengerId?: string;
  @IsNumber()
  pickupLat: number;

  @IsNumber()
  pickupLng: number;

  @IsString()
  @IsNotEmpty()
  pickupAddress: string;

  /** Landmark for the driver, e.g. "in front of 7-Eleven". */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  pickupNote?: string;

  @IsNumber()
  destLat: number;

  @IsNumber()
  destLng: number;

  @IsString()
  @IsNotEmpty()
  destAddress: string;

  @IsBoolean()
  @IsOptional()
  isEmergency?: boolean;

  @IsString()
  @IsOptional()
  scheduledAt?: string;

  @IsString()
  @IsOptional()
  preferredDriverId?: string;

  @IsEnum(['MOTO', 'TAXI'])
  @IsOptional()
  serviceType?: 'MOTO' | 'TAXI';

  @IsEnum(['PUBLIC_TAXI', 'PRIVATE_CAR_FOR_HIRE'])
  @IsOptional()
  taxiCategory?: 'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE';

  @IsString()
  @IsOptional()
  idempotencyKey?: string;
}

export class FareEstimateDto {
  @IsNumber()
  pickupLat: number;

  @IsNumber()
  pickupLng: number;

  @IsNumber()
  destLat: number;

  @IsNumber()
  destLng: number;

  @IsString()
  @IsOptional()
  serviceType?: string;
}

export class DriverArrivalDto {
  @IsNumber()
  lat: number;

  @IsNumber()
  lng: number;

  @IsNumber()
  @IsOptional()
  accuracyMeters?: number;

  @IsNumber()
  @IsOptional()
  clientTimestamp?: number;
}

// --- Credit System DTOs ---

export class TopupDto {
  @IsString()
  @IsNotEmpty()
  passengerId: string;

  @IsNumber()
  @Min(20, { message: 'Minimum top-up is 20 THB' })
  amount: number; // Cash amount in THB

  @IsString()
  @IsOptional()
  paymentMethod?: string; // e.g. 'PROMPTPAY'
}

export class CreateTopupIntentDto {
  /** Price and points are looked up on the server; the client can never send an amount. */
  @IsIn(TOPUP_PACKAGE_IDS, { message: 'Unknown top-up package' })
  packageId: string;

  @IsIn(['PROMPTPAY'])
  @IsOptional()
  paymentMethod?: string;
}

export class BuyPassDto {
  @IsString()
  @Length(1, 20)
  packageId: string;

  /** What the app displayed. Never used as the price: a difference only refuses the purchase. */
  @IsInt()
  @IsOptional()
  shownAmountBaht?: number;

  @IsInt()
  @IsOptional()
  shownDays?: number;
}

export class RedeemPointsDto {
  @IsInt()
  @Min(1)
  @Max(1000000)
  points: number;

  /** What the app displayed. Never used as the result: a difference only refuses the exchange. */
  @IsInt()
  shownDays: number;

  /** Made by the client once per action, so a double tap or a retry counts once. */
  @IsUUID()
  requestId: string;
}

export class AdminPointOfferDto {
  @IsString()
  @Length(1, 60)
  name: string;

  @IsInt()
  @Min(1)
  @Max(10000)
  points: number;

  @IsInt()
  @Min(1)
  @Max(MAX_DAYS_PER_REDEEM)
  days: number;

  @IsBoolean()
  active: boolean;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString()
  endsOn: string | null;
}

export class AdminPassPackageDto {
  @IsString()
  @Length(1, 20)
  name: string;

  @IsInt()
  @Min(PASS_PACKAGE_LIMITS.minBaht, { message: `ราคาต้องไม่ต่ำกว่า ${PASS_PACKAGE_LIMITS.minBaht} บาท` })
  @Max(PASS_PACKAGE_LIMITS.maxBaht)
  amountBaht: number;

  @IsInt()
  @Min(1)
  @Max(PASS_PACKAGE_LIMITS.maxDays)
  days: number;

  @IsString()
  @Length(0, 60)
  tagline: string;

  @IsBoolean()
  recommended: boolean;

  @IsBoolean()
  active: boolean;

  @IsInt()
  @Min(0)
  @Max(9999)
  sortOrder: number;
}

export class AdminTrialDaysDto {
  @IsInt({ message: 'จำนวนวันต้องเป็นจำนวนเต็ม' })
  @Min(0)
  @Max(MAX_TRIAL_DAYS, { message: `ทดลองฟรีได้ไม่เกิน ${MAX_TRIAL_DAYS} วัน` })
  days: number;
}

export class AdminAdjustPassDto {
  @IsUUID()
  passengerId: string;

  @IsInt()
  @Min(-365)
  @Max(365)
  @NotEquals(0)
  days: number;

  @IsString()
  @Length(3, 300)
  reason: string;

  /** Made by the client once per action, so a double click counts once. */
  @IsUUID()
  requestId: string;

  @IsUUID()
  @IsOptional()
  tripId?: string;
}

export class AdminRefundDto {
  @IsString()
  @IsNotEmpty()
  passengerId: string;

  @IsString()
  @IsOptional()
  tripId?: string;

  @IsNumber()
  @Min(1)
  @Max(1000)
  points: number;

  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class AdminPaymentRefundDto {
  /** The customer's own address: Stripe asks there for the bank account to pay back to. */
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  reason: string;
}

const trimmed = Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class AdminBankAccountDto {
  @IsString()
  @MaxLength(30)
  promptpayId: string;

  @trimmed
  @IsString()
  @Length(2, 60)
  bankName: string;

  @trimmed
  @IsString()
  @Length(2, 120)
  accountName: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  accountNo?: string;

  @IsBoolean()
  salesOpen: boolean;
}

export class AdminBankApproveDto {
  @IsString()
  @MaxLength(60)
  bankRef: string;

  /** Staff state that the money is in the account; a slip alone is not proof. */
  @IsIn([true])
  moneyReceived: boolean;
}

export class AdminBankRejectDto {
  @trimmed
  @IsString()
  @Length(3, 300)
  reason: string;

  /** false = ask for another slip, true = close the purchase. */
  @IsBoolean()
  final: boolean;
}

export class AdminBankRefundDto {
  @IsString()
  @MaxLength(60)
  bankRef: string;

  @trimmed
  @IsString()
  @Length(3, 300)
  reason: string;
}

export class AdminAdjustPointsDto {
  @IsString()
  @IsNotEmpty()
  passengerId: string;

  @IsNumber()
  @Min(-500)
  @Max(500)
  pointsDelta: number;

  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class UpdatePassengerStatusDto {
  @IsString()
  @IsNotEmpty()
  passengerId: string;

  @IsIn(['ACTIVE', 'SUSPENDED', 'BANNED'])
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED';

  @IsString()
  @IsOptional()
  reason?: string;
}

export class ConfirmTopupDto {
  @IsString()
  @IsNotEmpty()
  paymentRef: string;
}

// --- Promotion Engine DTOs ---

export type PromoType = 'TOPUP_BONUS' | 'RIDE_DISCOUNT';

export interface PromotionRule {
  id: string;
  name: string;
  type: PromoType;
  description: string;

  // Conditions
  condition: {
    minTopupAmount?: number;
    maxPriorRides?: number;
    startTime?: string; // HH:mm
    endTime?: string;
    allowedAreaIds?: string[]; // New: Area Constraint
  };

  // Time-based Activation
  startDate?: string; // ISO Date
  endDate?: string;   // ISO Date

  // Anti-Abuse & Budgeting
  maxUsagePerUser?: number; // 0 = unlimited
  maxTotalUsage?: number;   // New: Global Budget Cap (e.g., first 1000 people)
  currentTotalUsage: number; // New: Tracking

  // Benefits
  benefit: {
    bonusPoints?: number;
    isFree?: boolean;
    discountAmount?: number;
  };

  active: boolean;
  stats: {
    usersCount: number;
    totalPointsGiven: number;
    estimatedRevenueGenerated: number; // For ROI simulation
  };
}

export class CreatePromotionDto {
  @IsString()
  name: string;

  @IsEnum(['TOPUP_BONUS', 'RIDE_DISCOUNT'])
  type: PromoType;

  @IsNumber()
  @IsOptional()
  minTopupAmount?: number;

  @IsNumber()
  @IsOptional()
  bonusPoints?: number;

  @IsBoolean()
  @IsOptional()
  isFreeRide?: boolean;

  @IsNumber()
  @IsOptional()
  maxUsagePerUser?: number;

  @IsNumber()
  @IsOptional()
  maxTotalUsage?: number;

  @IsDateString()
  @IsOptional()
  startDate?: string;

  @IsDateString()
  @IsOptional()
  endDate?: string;

  @IsString()
  @IsOptional()
  startTime?: string; // HH:mm

  @IsString()
  @IsOptional()
  endTime?: string; // HH:mm

  @IsArray()
  @IsOptional()
  allowedAreaIds?: string[];
}

// --- Admin DTOs ---

export class OverrideQueueDto {
  @IsString()
  @IsNotEmpty()
  winId: string;

  @IsString()
  @IsNotEmpty()
  driverId: string;

  @IsString()
  reason: string;
}

export class DateRangeDto {
  @IsString()
  startDate: string;

  @IsString()
  endDate: string;
}

export class DailyCloseDto {
  @IsDateString()
  date: string;

  @IsString()
  confirmedBy: string;
}

export interface AreaPerformance {
  areaId: string;
  areaName: string;
  totalRides: number;
  revenue: number; // Based on 2 THB per ride (or actual rate)
  bonusCost: number; // Points given as bonuses used in this area
  grossMargin: number;
}

// --- Dual Mobility DTOs (Stage 2) ---

export class RegisterVehicleDto {
  @IsEnum(['MOTORCYCLE', 'PUBLIC_TAXI', 'PRIVATE_CAR_FOR_HIRE'])
  @IsNotEmpty()
  category: 'MOTORCYCLE' | 'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE';

  @IsString()
  @IsNotEmpty()
  plate: string;

  @IsString()
  @IsNotEmpty()
  province: string;

  @IsString()
  @IsNotEmpty()
  brand: string;

  @IsString()
  @IsNotEmpty()
  model: string;

  @IsString()
  @IsNotEmpty()
  color: string;

  @IsNumber()
  @IsOptional()
  year?: number;

  @IsNumber()
  @IsOptional()
  passenger_capacity?: number;
}

export class UploadVehicleDocumentDto {
  @IsString()
  @IsNotEmpty()
  document_type: string;

  @IsString()
  @IsNotEmpty()
  file_url: string;

  @IsDateString()
  @IsOptional()
  expiry_date?: string;
}

export class ToggleServiceDto {
  @IsBoolean()
  @IsOptional()
  is_online?: boolean;

  @IsBoolean()
  @IsOptional()
  is_enabled?: boolean;
}

export class SelectActiveVehicleDto {
  @IsString()
  @IsNotEmpty()
  vehicle_id: string;
}

export class TaxiOfferActionDto {
  @IsString()
  @IsNotEmpty()
  offerId: string;

  @IsString()
  @IsNotEmpty()
  tripId: string;

  @IsString()
  @IsOptional()
  reason?: string;
}

/**
 * Driver -> passenger rating submitted after a completed trip.
 * Stored on the trip as `driver_rating` (distinct from `passenger_rating`,
 * which is the passenger's rating of the driver).
 */
export class RatePassengerDto {
  @IsNumber()
  @Min(1)
  @Max(5)
  rating: number;

  @IsString()
  @IsOptional()
  @Length(0, 500)
  note?: string;
}

export class ResolveSupportTicketDto {
  @IsIn(['REJECTED', 'RESOLVED', 'INVESTIGATING'])
  status: 'REJECTED' | 'RESOLVED' | 'INVESTIGATING';

  @IsString()
  @IsOptional()
  @Length(0, 1000)
  resolutionNote?: string;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(500)
  refundPoints?: number;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(90)
  compensationDays?: number;
}

export class CreateAdminStaffDto {
  @IsString()
  @IsNotEmpty()
  @Length(3, 64)
  username: string;

  @IsString()
  @IsOptional()
  displayName?: string;

  @IsString()
  @IsNotEmpty()
  @Length(12, 128)
  password: string;

  @IsString()
  @IsNotEmpty()
  role: string;

  @IsArray()
  @IsOptional()
  assignedProvinces?: string[];

  @IsArray()
  @IsOptional()
  assignedStationIds?: string[];
}

export class UpdateAdminStaffDto {
  @IsString()
  @IsOptional()
  role?: string;

  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @IsString()
  @IsOptional()
  displayName?: string;

  @IsString()
  @IsOptional()
  @Length(12, 128)
  newPassword?: string;

  @IsArray()
  @IsOptional()
  assignedProvinces?: string[];

  @IsArray()
  @IsOptional()
  assignedStationIds?: string[];
}

export class AdminLoginDto {
  @IsString()
  @IsNotEmpty()
  @Length(2, 64)
  username: string;

  @IsString()
  @IsNotEmpty()
  @Length(1, 128)
  password: string;
}

export class AdminMfaActivateDto {
  @IsString()
  @IsNotEmpty()
  setupToken: string;

  @IsString()
  @IsNotEmpty()
  @Length(6, 12)
  code: string;
}

export class AdminMfaVerifyDto {
  @IsString()
  @IsNotEmpty()
  challengeToken: string;

  @IsString()
  @IsNotEmpty()
  @Length(6, 12)
  code: string;
}

export class AdminChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  currentPassword: string;

  @IsString()
  @IsNotEmpty()
  @Length(12, 128)
  newPassword: string;
}

export class SetOtpProviderDto {
  @IsIn(['firebase', 'thaibulksms'], { message: 'provider must be firebase or thaibulksms' })
  provider: 'firebase' | 'thaibulksms';
}

export class DecideReferralDto {
  @IsIn(['PAY', 'REFUSE'])
  decision: 'PAY' | 'REFUSE';
}

export class AdminDriverRewardDto {
  @IsString()
  @Length(1, 80)
  name: string;

  @IsOptional()
  @IsString()
  @Length(0, 300)
  description?: string | null;

  @IsInt()
  @Min(1)
  @Max(1000000)
  points: number;

  /** How many in total; null means no limit. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  quantity?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  perDriverLimit?: number | null;

  @IsBoolean()
  active: boolean;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString()
  endsOn?: string | null;
}

export class RedeemRewardDto {
  /** What the app displayed; a different price now refuses the exchange. */
  @IsInt()
  shownPoints: number;

  /** Made by the client once per action, so a double tap or a retry counts once. */
  @IsUUID()
  requestId: string;
}

export class DecideRewardClaimDto {
  @IsIn(['DELIVER', 'REFUND'])
  decision: 'DELIVER' | 'REFUND';

  @IsOptional()
  @IsString()
  @Length(0, 200)
  voucherCode?: string;

  @IsOptional()
  @IsString()
  @Length(0, 300)
  note?: string;
}

export class SwitchCodeDto {
  @Matches(/^[0-9a-f]{64}$/)
  code: string;
}

export class CompleteSwitchDto extends SwitchCodeDto {
  @IsOptional()
  @IsBoolean()
  acceptTerms?: boolean;

  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;
}
