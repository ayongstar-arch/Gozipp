# GOZIPP Taxi Meter Fare Engine - Current Architecture Audit

## 1. Executive Summary
This audit examines the existing GOZIPP platform's fare calculation infrastructure, identifying capabilities, dependencies, and integration points for the Taxi Meter Fare Calculation Engine (TMFE) R1.0.

## 2. Technology Stack
- **Framework**: NestJS (Node.js TypeScript)
- **Database**: PostgreSQL with TypeORM
- **Caching/Real-time**: Redis (ioredis)
- **Spatial/Geometry**: PostGIS (via TypeORM spatial support)
- **Fare Calculation**: Custom engine in fare-estimation.service.ts
- **Matching/Dispatch**: taxi-matching.service.ts
- **Pricing Policy**: ServicePricingService with versioned policies
- **Admin Governance**: Role-based access control with approval workflow

## 2.1 Key Modules Identified

### 2.1.1 fare-estimation.service.ts
- **Function**: Core fare calculation engine
- **Features**:
  - calculateOfficialThaiTaxiMeter() - DLT-compliant Thai taxi meter calculation
  - estimateFare() - Estimates fare for MOTO and TAXI under GP 0% governance
  - dltRound() - DLT statutory rounding rule
  - calculateOfficialMotoFare() - MOTO fare calculation
  - calculateHaversineDistance() - Distance calculation with urban road winding factor (1.25x)
- **Interfaces**:
  - PricingPolicyConfig - Configuration for fare calculation
  - FareEstimateRequest - Input parameters
  - FareEstimateResult - Output structure
- **Key Dependencies**:
  - ServicePricingService - Policy resolution and versioning
  - ServiceZoneService - Zone availability checking
  - Redis - Policy caching
  - DataSource - Policy persistence

### 2.1.2 taxi-matching.service.ts
- **Function**: Driver-trips matching and dispatch
- **Features**:
  - Progressive radius search (GATE 3.1 & GATE 3.2)
  - Candidate ranking engine (GATE 3.3)
  - Offer/acceptance engine (GATE 3.4 & GATE 3.5)
  - Dispatch orchestrator
  - Telemetry & observability
- **Key Interfaces**:
  - TaxiMatchingConfig - Configuration
  - TaxiCandidate - Driver candidate
  - TaxiOffer - Driver offer structure
  - DispatchTelemetry - Dispatch telemetry

### 2.1.3 ServicePricingService
- **Function**: Pricing policy management
- **Features**:
  - Versioned policies (MOTO_PRICING, TAXI_PRICING, PUBLIC_PRICING)
  - Phased schedules
  - Approval workflow (DRAFT → PENDING_APPROVAL → APPROVED/REJECTED)
  - Redis caching
  - Policy persistence to PostgreSQL (service_pricing_policies, service_pricing_schedules, service_pricing_approvals)
- **Key Interfaces**:
  - PricingPolicyRecord - Policy record
  - EffectivePricingResolution - Resolved policy
  - TripPricingSnapshot - Trip pricing snapshot

### 2.1.4 Public Platform Modules
- public-platform/ - Core public platform with:
  - Provider management
  - Assignment lifecycle
  - RLS (Row Level Security)
  - Network governance
  - Audit services

## 3. Existing Fare Calculation Capabilities

### 3.1 Thai Taxi Meter Calculation (calculateOfficialThaiTaxiMeter)
- **Starting fare**: 35 THB (standard) / 40 THB (large vehicle)
- **Progressive distance bands**:
  - 1-10 km: 6.50 THB/km
  - 10-20 km: 7.00 THB/km
  - 20-40 km: 8.00 THB/km
  - 40-60 km: 8.50 THB/km
  - 60-80 km: 9.00 THB/km
  - 80+ km: 10.50 THB/km
- **Traffic time**: 3.00 THB/minute when speed ≤ 6 km/h
- **Rounding**: DLT rule (fractional ≤ 0.50 rounds down, > 0.50 rounds up)
- **Vehicle classification**: Standard (35 THB) vs Large (40 THB) based on isLargeVehicle flag
- **Legal reference**: 'กฎกระทรวงกำหนดอัตราค่าจ้างบรรทุกคนโดยสารสำหรับรถยนต์สาธารณะ พ.ศ. 2565'

### 3.2 MOTO Fare Calculation (calculateOfficialMotoFare)
- **Starting fare**: 25 THB (first 2 km)
- **Distance bands**: 
  - 2-5 km: 5 THB/km
  - Over 5 km: 10 THB/km
- **Surge multiplier**: 1.0 default (1.0-1.5 cap)
- **GP 0%**: Drivers receive 100% of fare

### 3.3 Pricing Policy System
- **Scopes**: MOTO_PRICING, TAXI_PRICING, PUBLIC_PRICING
- **Versioning**: Each policy has version_no with approval workflow
- **Points system**: MOTO = 2 points/trip, TAXI = 5 points/trip
- **GP 0%**: Both MOTO and TAXI drivers receive 100% of fare
- **Admin governance**: DRAFT → PENDING_APPROVAL → APPROVED/REJECTED workflow
- **Admin restrictions**: PUBLIC_PRICING is immutable (free 0 baht/0 points for citizens)

## 4. Integration Points

### 4.1 With Taxi Matching
- fare-estimation.service.ts is called during trip offer creation
- TaxiOffer.fare is set from the fare estimation result
- ServicePricingService.resolveEffectiveSync() resolves the effective policy

### 4.2 With Admin Governance
- ServicePricingService.updatePolicy() - Admin can update pricing policy
- ServicePricingService.submitDraft() - Create pricing draft
- ServicePricingService.decideApproval() - Approve/reject pricing changes
- All changes require admin role (SUPER_ADMIN or ADMIN)
- Changes are persisted to PostgreSQL and Redis

### 4.3 With Redis Caching
- Policy caching: pricing:v1:MOTO_PRICING, pricing:v1:TAXI_PRICING
- Trip telemetry logging
- Offer storage with TTL
- Driver location cache

## 4.4 Gaps and Opportunities

### Gaps (What's Missing for Full TMFE R1.0)
1. No explicit TariffConfigurationService - Policy is managed through ServicePricingService with limited tariff attributes
2. No dedicated DistanceFareCalculator - Distance fare is embedded in calculateOfficialThaiTaxiMeter()
3. No TrafficTimeCalculator - Traffic time calculation is part of the main meter function
4. No AdditionalChargeCalculator - Additional charges (airport, booking) not explicitly modeled
5. No RouteFareEstimator - Route-based estimation not separated
6. No FareBreakdownService - Breakdown is part of the main result interface
7. No FareValidationService - Validation is inline in estimateFare()
8. No FareAuditService - No dedicated audit service
9. No Admin UX for tariff governance - Admin actions are via API calls, not a dedicated interface
10. No Passenger UX specification - No fare estimate display specifications
11. No Driver UX specification - No driver-facing fare display specs

### Opportunities (What Can Be Leveraged)
- Existing Thai taxi meter calculation is DLT-compliant and ready to use
- GP 0% governance is already established and documented
- Versioned pricing policies provide a foundation for tariff management
- Redis caching is already in place for policy performance
- Admin approval workflow is already implemented
- PostgreSQL persistence provides audit trail capability
- Spatial data PostGIS support is available through TypeORM

## 5. Architecture Assessment

### 5.1 Strengths
- DLT-compliant calculation: Existing calculateOfficialThaiTaxiMeter() meets regulatory requirements
- GP 0% governance: Already documented and enforced
- Versioned policies: Provides foundation for tariff management
- Admin governance: Approval workflow already exists
- Spatial data support: PostGIS ready
- Test coverage: Existing tests in test/ directory

### 5.2 Weaknesses
- Fragmented tariff management: Policy attributes scattered across multiple interfaces
- No dedicated tariff versioning: Versioning is implicit through policy records
- No explicit tariff configuration UI: Admin must use API calls
- No separate fare breakdown service: Breakdown is inline in result
- No explicit route estimator: Route-based estimation not separated
- No explicit test plan for TMFE: Existing tests cover general fare estimation but not TMFE-specific cases

## 5. Recommendations

### 5.3 Immediate (No-Code Changes)
- Document existing capabilities
- Verify regulatory compliance of existing calculation
- Document current limitations
- Plan TMFE R1.0 incremental implementation

### 5.4 Short-Term (Code Changes within Approved Scope)
- Extract calculateOfficialThaiTaxiMeter() logic into dedicated DistanceFareCalculator and TrafficTimeCalculator
- Create TariffConfigurationService with proper attributes
- Implement FareBreakdownService with standardized response format
- Implement FareValidationService with boundary tests
- Create RouteFareEstimator leveraging existing route provider
- Create admin tariff configuration UI (within existing admin framework)
- Implement test plan from this audit

### 5.5 Long-Term (Beyond Scope)
- Historical fare reconstruction
- Multi-jurisdictional tariff support
- Real-time traffic integration
- Machine learning-based ETAs
- Integration with physical meter data

## 6. Conclusion
The GOZIPP platform already has a strong foundation for Taxi Meter Fare Calculation with:
- DLT-compliant Thai taxi meter calculation
- GP 0% governance already established
- Versioned pricing policies
- Admin approval workflow
- Spatial data support

The TMFE R1.0 should build upon these existing capabilities rather than replace them, following the additive implementation principle established in G0–G2. The focus should be on extracting, documenting, and formally structuring the existing logic while introducing the required administrative and UX components.

---
*Audit completed: 2026-12-13*
*Audit team: Senior Software Architect*
*Audit phase: PHASE 0 - Read-Only Audit*
*Awaiting: APPROVE GOZIPP TAXI METER ENGINE IMPLEMENTATION*