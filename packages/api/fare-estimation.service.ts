import { Injectable, BadRequestException } from '@nestjs/common';

export interface FareEstimateRequest {
  pickupLat: number;
  pickupLng: number;
  destLat: number;
  destLng: number;
  serviceType?: string; // 'MOTO' | 'TAXI' | 'PUBLIC_TAXI' | 'PRIVATE_CAR_FOR_HIRE'
  distanceKm?: number;
  durationMins?: number;
}

export interface FareEstimateResult {
  serviceType: string;
  vehicleCategory?: string;
  distanceKm: number;
  durationMins: number;
  estimatedFare: number;
  currency: string;
  breakdown: Record<string, any>;
  isQuotationConfirmed: boolean;
  isTestingQuotation?: boolean;
  requiresPoints?: number;
  disclaimer?: string;
}

@Injectable()
export class FareEstimationService {
  /**
   * Estimates fare for MOTO and TAXI under strict dual mobility governance.
   * MOTO: Preserves 0% driver commission and fixed 2 THB system fee.
   * TAXI: Internal test simulation only; real payment capture is strictly prohibited.
   */
  estimateFare(dto: FareEstimateRequest): FareEstimateResult {
    // 1. Validate coordinates
    if (
      dto.pickupLat === undefined || dto.pickupLng === undefined ||
      dto.destLat === undefined || dto.destLng === undefined ||
      isNaN(dto.pickupLat) || isNaN(dto.pickupLng) ||
      isNaN(dto.destLat) || isNaN(dto.destLng)
    ) {
      throw new BadRequestException('พิกัดจุดรับหรือจุดส่งไม่ถูกต้อง');
    }

    if (
      dto.pickupLat < -90 || dto.pickupLat > 90 ||
      dto.destLat < -90 || dto.destLat > 90 ||
      dto.pickupLng < -180 || dto.pickupLng > 180 ||
      dto.destLng < -180 || dto.destLng > 180
    ) {
      throw new BadRequestException('พิกัดอยู่นอกขอบเขตที่รองรับ');
    }

    // 2. Compute or use provided distance
    let distanceKm = dto.distanceKm;
    if (distanceKm === undefined || distanceKm <= 0) {
      distanceKm = this.calculateHaversineDistance(
        dto.pickupLat,
        dto.pickupLng,
        dto.destLat,
        dto.destLng
      );
    }
    distanceKm = Math.round(distanceKm * 10) / 10; // Round to 1 decimal place

    let durationMins = dto.durationMins;
    if (durationMins === undefined || durationMins <= 0) {
      // Assume 25 km/h urban traffic speed
      durationMins = Math.max(3, Math.ceil((distanceKm / 25) * 60));
    }

    const rawService = (dto.serviceType || 'MOTO').toUpperCase();

    // 3. MOTO Estimation
    if (rawService === 'MOTO') {
      return {
        serviceType: 'MOTO',
        distanceKm,
        durationMins,
        estimatedFare: 2.0,
        currency: 'THB',
        breakdown: {
          driverCommissionRate: 0.0,
          passengerSystemFee: 2.0,
          description: '0% Driver Commission. 2 THB System Support Fee.',
        },
        isQuotationConfirmed: true,
        requiresPoints: 2,
      };
    }

    // 4. TAXI Estimation (PUBLIC_TAXI or PRIVATE_CAR_FOR_HIRE)
    const isLarge = rawService === 'TAXI_LARGE' || (dto as any).vehicleCategory === 'LARGE_TAXI';
    const vehicleCategory = rawService === 'PRIVATE_CAR_FOR_HIRE' ? 'PRIVATE_CAR_FOR_HIRE' : 'PUBLIC_TAXI';

    const dltCalculation = this.calculateOfficialThaiTaxiMeter(distanceKm, durationMins, isLarge);

    return {
      serviceType: 'TAXI',
      vehicleCategory,
      distanceKm,
      durationMins,
      estimatedFare: dltCalculation.estimatedFare,
      currency: 'THB',
      breakdown: {
        ...dltCalculation.breakdown,
        minFare: dltCalculation.minFare,
        maxFare: dltCalculation.maxFare,
        note: 'คำนวณตามอัตรามิเตอร์จริงของกรมการขนส่งทางบก (ขบ.)',
      },
      isQuotationConfirmed: false,
      isTestingQuotation: true,
      disclaimer: 'GOZIPP TAXI is currently in staging certification — คำนวณตามอัตราค่าโดยสารมิเตอร์จริงของกรมการขนส่งทางบก พ.ศ. 2565',
    };
  }

  /**
   * Official Thai Taxi Meter calculation pursuant to Ministerial Regulation B.E. 2565
   * (Effective January 13, 2023 onwards by the Department of Land Transport).
   *
   * @param distanceKm Total road distance in kilometers
   * @param durationMins Estimated total trip duration in minutes
   * @param isLargeVehicle True for engine > 2000cc / 7-seater vans (starts at 40 THB)
   */
  public calculateOfficialThaiTaxiMeter(
    distanceKm: number,
    durationMins: number,
    isLargeVehicle = false
  ): {
    estimatedFare: number;
    minFare: number;
    maxFare: number;
    breakdown: {
      baseFare: number;
      distanceFare: number;
      trafficDelayMins: number;
      trafficDelayFare: number;
      tierBreakdown: Array<{ tier: string; km: number; ratePerKm: number; subtotal: number }>;
      legalReference: string;
    };
  } {
    // 1. Base fare covers first 1.0 km
    const baseFare = isLargeVehicle ? 40.0 : 35.0;
    let distRemaining = Math.max(0, distanceKm - 1.0);
    let distanceFare = 0.0;
    const tierBreakdown: Array<{ tier: string; km: number; ratePerKm: number; subtotal: number }> = [];

    // Tier 1: > 1 km up to 10 km (max 9 km @ 6.50 THB/km)
    if (distRemaining > 0) {
      const kmInTier = Math.min(distRemaining, 9.0);
      const subtotal = Math.round(kmInTier * 6.50 * 100) / 100;
      distanceFare += subtotal;
      tierBreakdown.push({ tier: '1.1 - 10 กม.', km: kmInTier, ratePerKm: 6.50, subtotal });
      distRemaining -= kmInTier;
    }

    // Tier 2: > 10 km up to 20 km (max 10 km @ 7.00 THB/km)
    if (distRemaining > 0) {
      const kmInTier = Math.min(distRemaining, 10.0);
      const subtotal = Math.round(kmInTier * 7.00 * 100) / 100;
      distanceFare += subtotal;
      tierBreakdown.push({ tier: '10.1 - 20 กม.', km: kmInTier, ratePerKm: 7.00, subtotal });
      distRemaining -= kmInTier;
    }

    // Tier 3: > 20 km up to 40 km (max 20 km @ 8.00 THB/km)
    if (distRemaining > 0) {
      const kmInTier = Math.min(distRemaining, 20.0);
      const subtotal = Math.round(kmInTier * 8.00 * 100) / 100;
      distanceFare += subtotal;
      tierBreakdown.push({ tier: '20.1 - 40 กม.', km: kmInTier, ratePerKm: 8.00, subtotal });
      distRemaining -= kmInTier;
    }

    // Tier 4: > 40 km up to 60 km (max 20 km @ 8.50 THB/km)
    if (distRemaining > 0) {
      const kmInTier = Math.min(distRemaining, 20.0);
      const subtotal = Math.round(kmInTier * 8.50 * 100) / 100;
      distanceFare += subtotal;
      tierBreakdown.push({ tier: '40.1 - 60 กม.', km: kmInTier, ratePerKm: 8.50, subtotal });
      distRemaining -= kmInTier;
    }

    // Tier 5: > 60 km up to 80 km (max 20 km @ 9.00 THB/km)
    if (distRemaining > 0) {
      const kmInTier = Math.min(distRemaining, 20.0);
      const subtotal = Math.round(kmInTier * 9.00 * 100) / 100;
      distanceFare += subtotal;
      tierBreakdown.push({ tier: '60.1 - 80 กม.', km: kmInTier, ratePerKm: 9.00, subtotal });
      distRemaining -= kmInTier;
    }

    // Tier 6: > 80 km upwards (all remaining @ 10.50 THB/km)
    if (distRemaining > 0) {
      const kmInTier = distRemaining;
      const subtotal = Math.round(kmInTier * 10.50 * 100) / 100;
      distanceFare += subtotal;
      tierBreakdown.push({ tier: '80.1 กม. ขึ้นไป', km: kmInTier, ratePerKm: 10.50, subtotal });
      distRemaining = 0;
    }

    // 2. Traffic Congestion / Delay (เมื่อรถเคลื่อนที่ได้ไม่เกิน 6 กม./ชม.)
    // Under typical Bangkok urban conditions, approx 25% - 35% of duration is spent waiting at signals or congestion
    // Statutory rate: 3.00 THB per minute
    const normalFreeFlowMins = Math.ceil((distanceKm / 45) * 60); // free-flow travel time at 45 km/h
    const estimatedDelayMins = Math.max(0, Math.round(durationMins - normalFreeFlowMins));
    // Mid estimate uses realistic urban delay
    const trafficDelayMins = Math.max(0, Math.round(durationMins * 0.28));
    const trafficDelayFare = trafficDelayMins * 3.00;

    // 3. Raw Fare & Rounding pursuant to DLT rules
    // (Fraction <= 0.5 round down to integer, > 0.5 round up to integer)
    const rawMidFare = baseFare + distanceFare + trafficDelayFare;
    const estimatedFare = this.dltRound(rawMidFare);

    // Min fare: free flow with low traffic delay (~10% delay)
    const minDelayMins = Math.max(0, Math.round(durationMins * 0.10));
    const rawMinFare = baseFare + distanceFare + (minDelayMins * 3.00);
    const minFare = Math.max(baseFare, this.dltRound(rawMinFare));

    // Max fare: heavy traffic delay (~45% delay)
    const maxDelayMins = Math.max(0, Math.round(durationMins * 0.45));
    const rawMaxFare = baseFare + distanceFare + (maxDelayMins * 3.00);
    const maxFare = Math.max(estimatedFare, this.dltRound(rawMaxFare));

    return {
      estimatedFare,
      minFare,
      maxFare,
      breakdown: {
        baseFare,
        distanceFare: Math.round(distanceFare * 100) / 100,
        trafficDelayMins,
        trafficDelayFare,
        tierBreakdown,
        legalReference: 'กฎกระทรวงกำหนดอัตราค่าจ้างบรรทุกคนโดยสารฯ พ.ศ. 2565 (มีผลบังคับใช้ 13 ม.ค. 2566)',
      },
    };
  }

  /**
   * DLT statutory rounding: <= 0.50 THB rounded down, > 0.50 THB rounded up to integer.
   */
  public dltRound(amount: number): number {
    const floor = Math.floor(amount);
    const decimal = amount - floor;
    return decimal > 0.5 ? Math.ceil(amount) : floor;
  }

  private calculateHaversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Earth's radius in km
    const dLat = this.deg2rad(lat2 - lat1);
    const dLon = this.deg2rad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.deg2rad(lat1)) * Math.cos(this.deg2rad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  private deg2rad(deg: number): number {
    return deg * (Math.PI / 180);
  }
}
