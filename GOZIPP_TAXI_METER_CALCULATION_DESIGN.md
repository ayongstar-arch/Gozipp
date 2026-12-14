# GOZIPP Taxi Meter Fare Engine - Calculation Design

## 1. Purpose
Design the Taxi Meter Fare Calculation Engine (TMFE) R1.0 with deterministic, decimal-safe fare computation based on DLT-compliant Thai taxi meter regulations.

## 2. Calculation Algorithm Design

### 2.1 Distance Fare Calculation (Progressive)

**Conceptual Pseudocode**:

```pseudo
function calculateDistanceFare(distanceKm, tariff):
    validate distanceKm >= 0
    fare = tariff.startingFare
    remainingDistance = max(0, distanceKm - 1)
    
    for each distanceBand in tariff.distanceBands:
        if remainingDistance <= 0:
            break
        applicableDistance = min(remainingDistance, distanceBand.capacity)
        fare += applicableDistance * distanceBand.rate
        remainingDistance -= applicableDistance
    
    return fare
```

**Concrete Example** (15 km trip, 35 THB starting fare):
- fare = 35 (starting fare)
- remainingDistance = 15 - 1 = 14
- Band 1 (1-10 km): applicableDistance = min(14, 9) = 9, fare += 9 × 6.50 = 58.50, remainingDistance = 14 - 9 = 5
- Band 2 (10-20 km): applicableDistance = min(5, 10) = 5, fare += 5 × 7.00 = 35.00, remainingDistance = 5 - 5 = 0 → break
- **Total fare = 35 + 58.50 + 35.00 = 128.50 THB**

### 2.2 Traffic-Time Fare Calculation

**Conceptual Pseudocode**:

```pseudo
function calculateTrafficFare(qualifyingTrafficMinutes, tariff):
    validate qualifyingTrafficMinutes >= 0
    return qualifyingTrafficMinutes * tariff.trafficRatePerMinute
```

**Key Rules**:
- Rate: 3.00 THB per minute (when speed ≤ 6 km/h)
- Qualifying time only - not all trip duration
- Must distinguish: distance travelled vs. time accumulated vs. ordinary travel time
- Do not charge traffic time twice
- If route estimation data used: label as estimated
- For actual trip reconciliation: use verified meter readings or legally validated source

**Example** (20-minute traffic delay):
- Traffic fare = 20 × 3.00 = 90.00 THB

### 2.3 Total Estimated Fare

**Conceptual Pseudocode**:

```pseudo
function calculateEstimatedFare(input):
    distanceFare = calculateDistanceFare(input.distanceKm, input.tariff)
    trafficFare = calculateTrafficFare(
        input.estimatedTrafficMinutes,
        input.tariff
    )
    additionalCharges = calculateEligibleAdditionalCharges(input)
    total = distanceFare + trafficFare + additionalCharges
    
    return structuredFareBreakdown
```

**Rounding**: Use integer satang or decimal arithmetic library. Define rounding rules after checking applicable meter regulation and physical meter behavior.

## 3. Route-Based Fare Estimation

### 3.1 Required Inputs
- Origin coordinates (pickupLat, pickupLng)
- Destination coordinates (destLat, destLng)
- Selected route (polyline or summary)
- Estimated distance (km)
- Estimated duration (minutes)
- Estimated traffic duration (minutes)
- Vehicle category (STANDARD, LARGE)
- Booking channel (APP, PHONE, WALK_IN)
- Pickup location type (AIRPORT, STANDARD, RAILWAY_STATION)
- Eligible additional charges

### 3.2 Per-Route Calculation
For each route, calculate:
- Estimated distance fare
- Estimated traffic fare
- Eligible additional charges
- Estimated total fare
- Estimated duration
- Route distance
- Confidence / uncertainty information

**Display as estimate, not guaranteed meter price**:
```
Estimated fare: 158.50 THB
(Comprises: starting 35.00 + distance 93.50 + traffic 30.00)
```

**If traffic information unavailable**: 
- Clearly state traffic charge is excluded or estimated using disclosed assumption
- Never fabricate distance or traffic data

## 4. Fare Breakdown Response Design

### 4.1 Standard API Response Format

```json
{
  "fareType": "METER_ESTIMATE",
  "currency": "THB",
  "vehicleCategory": "STANDARD_TAXI",
  "tariffVersion": "BANGKOK_TAXI_2024",
  "distanceKm": 15.0,
  "estimatedTrafficMinutes": 10,
  "breakdown": {
    "startingFare": 35.00,
    "distanceFare": 93.50,
    "trafficFare": 30.00,
    "bookingCharge": 0.00,
    "airportCharge": 0.00,
    "expresswayToll": 0.00,
    "otherCharges": 0.00
  },
  "estimatedTotal": 158.50,
  "isGuaranteedFare": false,
  "disclaimer": "Estimated taxi meter fare. Actual fare is determined by the approved physical taxi meter installed in the vehicle."
}
```

**Values are illustrative only** - actual implementation must calculate breakdown dynamically.

### 4.2 Breakdown Fields Description

| Field | Description |
|---|---|
| startingFare | Base fare (35 THB standard / 40 THB large) |
| distanceFare | Progressive distance-based fare (THB) |
| trafficFare | Time-based charge when speed ≤ 6 km/h (THB) |
| bookingCharge | Electronic booking fee (20 THB if applicable) |
| airportCharge | Airport queue surcharge (50 THB if applicable) |
| expresswayToll | Actual toll amount (paid separately) |
| otherCharges | Other legally verified charges (THB) |
| estimatedTotal | Sum of all above (THB) |
| isGuaranteedFare | Always false for meter estimates |
| disclaimer | Must display: "Estimated fare. Actual fare from physical meter." |

## 5. Tariff Configuration Design

### 5.1 Required Attributes (Tariff Record)

| Attribute | Type | Description |
|---|---|---|
| tariff_id | string | Unique identifier (UUID) |
| tariff_name | string | Human-readable name |
| jurisdiction | string | Geographic coverage (e.g., BANGKOK_METRO) |
| vehicle_category | enum [STANDARD, LARGE] | Vehicle type |
| starting_fare | number (THB) | Fare for first 1 km |
| distance_bands | array | Progressive rate bands: [{from_km, to_km, rate_per_km}] |
| traffic_rate_per_minute | number (THB) | 3.00 default |
| additional_charge_rules | array | [{charge_type, condition, amount}] |
| effective_from | date | Start validity |
| effective_until | date | End validity |
| source_reference | string | Regulatory document reference |
| source_document_version | string | Document version |
| approval_status | enum [DRAFT, PENDING_APPROVAL, ACTIVE, SUPERSEDED, REJECTED] | Workflow status |
| created_at | datetime | Creation timestamp |
| approved_by | string | Admin who approved |
| change_summary | string | Change description |

**Tariff Change Rules**:
- Must follow: DRAFT → PENDING_APPROVAL → APPROVED/SUPERSEDED/REJECTED
- Admin approval required for ACTIVATE change
- SUPER_ADMIN required for fee/commission changes
- Pending approvals must be explicitly reviewed before activation
- Fare calculation must record tariff_version used

### 5.2 Versioning Rules
- Each tariff version must have unique tariff_id
- Fare calculation must retain the tariff version used at calculation time
- Historical trips must not be recalculated using newer tariff unless explicitly requested for comparison
- Change summary must document what changed and why

## 6. Calculation Algorithm - Detailed Pseudocode

### 6.1 Full Workflow

```pseudo
function calculateEstimatedFare(input):
    # 1. Validate inputs
    if input.distanceKm < 0 or input.tariff is null:
        return error
    
    # 2. Calculate distance fare
    distanceFare = calculateDistanceFare(input.distanceKm, input.tariff)
    
    # 3. Calculate traffic fare
    trafficFare = calculateTrafficFare(
        input.estimatedTrafficMinutes,
        input.tariff
    )
    
    # 4. Calculate eligible additional charges
    additionalCharges = calculateEligibleAdditionalCharges(input)
    
    # 4. Compute total
    total = distanceFare + trafficFare + additionalCharges
    
    # 5. Apply rounding (DLT rule)
    total = dltRound(total)
    
    # 6. Build breakdown
    breakdown = buildBreakdown(
        distanceFare, trafficFare, additionalCharges, tariff
    )
    
    # 6. Return structured result
    return {
        "fareType": "METER_ESTIMATE",
        "currency": "THB",
        "vehicleCategory": input.tariff.vehicle_category,
        "tariffVersion": input.tariff.tariff_id,
        "distanceKm": input.distanceKm,
        "estimatedTrafficMinutes": input.estimatedTrafficMinutes,
        "breakdown": breakdown,
        "estimatedTotal": total,
        "isGuaranteedFare": false,
        "disclaimer": "Estimated fare. Actual fare from physical meter."
    }
```

### 6.2 Distance Fare Sub-Algorithm

```pseudo
function calculateDistanceFare(distanceKm, tariff):
    if distanceKm < 0:
        return error
    
    fare = tariff.startingFare
    remainingDistance = max(0, distanceKm - 1)  # 1 km already included in starting fare
    
    for each band in tariff.distanceBands:
        if remainingDistance <= 0:
            break
        applicableDistance = min(remainingDistance, band.to_km - band.from_km)
        fare += applicableDistance * band.rate_per_km
        remainingDistance -= applicableDistance
    
    return fare
```

### 2.3 Traffic Fare Sub-Algorithm

```pseudo
function calculateTrafficFare(qualifyingTrafficMinutes, tariff):
    if qualifyingTrafficMinutes < 0:
        return error
    
    return qualifyingTrafficMinutes * tariff.traffic_rate_per_minute
```

## 7. Decimal Arithmetic Safety

**Rule**: Use integer satang (1 THB = 100 satang) or a decimal arithmetic library (e.g., decimal.js).

**Never use**: Uncontrolled binary floating-point arithmetic for monetary calculations.

**Rounding Protocol**:
- Initial rounding: After each addition/subtraction operation
- Final rounding: DLT rule (fractional ≤ 0.50 rounds down, > 0.50 rounds up) as implemented in `dltRound()`
- Intermediate calculations: Maintain full precision, round only at boundaries

**Example** (using satang):
- 35.50 THB = 3550 satang
- 6.50 THB/km = 650 satang/km
- Total: 3550 + (9 × 650) + (5 × 700) = 3550 + 5850 + 3500 = 12900 satang = 129.00 THB
- Wait, example should match: 35 + 58.50 + 35.00 = 128.50 THB = 12850 satang

## 8. Boundary & Validation Tests

### 7.1 Distance Tests
- 0 km → starting fare only
- 1 km → starting fare only
- 2 km → starting fare + 1 km band
- 5 km → starting fare + 4 km × 6.50
- 10 km → starting fare + 9 km × 6.50
- 10.1 km → starting fare + 9 km × 6.50 + 0.1 km × 7.00
- 15 km → starting fare + 9 km × 6.50 + 5 km × 7.00
- 20 km → starting fare + 9 km × 6.50 + 10 km × 7.00
- 20.1 km → starting fare + 9 km × 6.50 + 10 km × 7.00 + 0.1 km × 8.00
- 40 km → full calculation up to 40 km
- 40.1 km → adds 0.1 km × 8.50
- 60 km → full calculation up to 60 km
- 60.1 km → adds 0.1 km × 9.00
- 80 km → full calculation up to 80 km
- 80.1 km → adds 0.1 km × 10.50
- 100 km → beyond 80 km band

### 7.2 Starting Fare Tests
- Standard taxi starting at 35 THB
- Large vehicle starting at 40 THB
- Vehicle category validation

### 7.3 Traffic Tests
- 0 minutes → no traffic fare
- 1 minute → 3.00 THB
- 10 minutes → 30.00 THB
- 30 minutes → 90.00 THB
- Missing traffic data → no traffic fare charged
- Invalid negative traffic duration → error/validation failure

### 7.4 Additional Charge Tests
- No additional charge (default)
- Eligible electronic booking charge (20 THB when condition met)
- Ineligible electronic booking charge (should not apply)
- Eligible airport queue charge (50 THB when condition met)
- Ordinary airport destination without airport pickup surcharge
- Expressway toll (actual amount, separate)
- Multiple eligible charges (cumulative, if all conditions met)

### 7.5 Boundary & Validation Tests
- Null distance → error
- Negative distance → error
- Invalid vehicle category → error
- Invalid tariff version → error/fallback to default
- Expired tariff → error/fallback to previous active tariff
- Future tariff → error/fallback to previous active tariff
- Overlapping tariff effective dates → error, use last valid
- Decimal precision → test with various decimal values
- Duplicate calculation requests → same result (deterministic)

### 7.6 Regression Tests
Confirm new module does NOT alter:
- MOTO fare calculation
- MOTO FairQueue
- Existing TAXI booking lifecycle
- Existing passenger payment
- Existing driver payment
- Existing points and commission
- Existing Redis behavior

## 8. Acceptance Criteria
The module design is accepted only if:
1. Progressive distance calculation is correct
2. Starting fare is vehicle-category specific
3. Traffic time is calculated separately
4. Additional charges are conditional
5. Tariff values are versioned
6. Historical calculations are reproducible
7. All money calculations are decimal-safe
8. Route estimates are clearly identified as estimates
9. API responses provide a transparent fare breakdown
10. Admin tariff changes require approval
11. All critical boundary tests pass
12. Existing GOZIPP Core behavior remains unchanged

---
*Calculation Design completed: 2026-12-13*
*Design team: Senior Software Architect*
*Design phase: PHASE 0 - Read-Only Audit*