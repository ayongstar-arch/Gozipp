# GOZIPP Taxi Meter Fare Engine - Test Plan

## 1. Purpose

Define the comprehensive unit-test plan for the Taxi Meter Fare Calculation Engine (TMFE) R1.0, ensuring all calculation algorithms, boundary conditions, and regression tests are covered.

## 2. Test Organization

### 2.1 Test Framework

- **Runtime**: Node.js with Jest (or existing test infrastructure)
- **Type**: Unit tests only (no integration/e2e in Phase 1)
- **Coverage Goal**: 100% of calculation logic branches
- **Decimal Arithmetic**: Use decimal.js or integer satang arithmetic

### 2.2 Test Directory Structure

```
test/
  fare/
    distance/
      distance-test.ts
    traffic/
      traffic-test.ts
    breakdown/
      breakdown-test.ts
    additional-charges/
      additional-charges-test.ts
    validation/
      validation-test.ts
  tariff/
    tariff-management-test.ts
  integration/
    regression-test.ts
```

## 3. Distance Fare Tests

### 3.1 Boundary Tests (progressive band traversal)

| Test Case | distanceKm | Expected Distance Fare (THB) | Starting Fare | Description |
|---|---|---|---|---|
| D001 | 0 | 35.00 | 35 (standard) | Zero km: starting fare only |
| D002 | 1 | 35.00 | 35 (standard) | One km: starting fare only |
| D003 | 2 | 41.50 | 35 (standard) | 1 km in band + 1 km boundary |
| D004 | 5 | 60.00 | 35 (standard) | 4 km × 6.50 within 1-10 km band |
| D005 | 10 | 98.00 | 35 (standard) | 9 km × 6.50 exactly at 10 km boundary |
| D006 | 10.1 | 105.70 | 35 (standard) | 9 km × 6.50 + 0.1 km × 7.00 |
| D007 | 15 | 128.50 | 35 (standard) | 9 km × 6.50 + 5 km × 7.00 (example from spec) |
| D008 | 20 | 163.00 | 35 (standard) | 9 km × 6.50 + 10 km × 7.00 exactly at 20 km boundary |
| D009 | 20.1 | 171.80 | 35 (standard) | 9 km × 6.50 + 10 km × 7.00 + 0.1 km × 8.00 |
| D010 | 40 | 311.00 | 35 (standard) | Full calculation up to 40 km |
| D011 | 40.1 | 319.50 | 35 (standard) | Adds 0.1 km × 8.50 |
| D012 | 60 | 446.00 | 35 (standard) | Full calculation up to 60 km |
| D013 | 60.1 | 455.50 | 35 (standard) | Adds 0.1 km × 9.00 |
| D014 | 80 | 605.00 | 35 (standard) | Full calculation up to 80 km |
| D015 | 80.1 | 616.50 | 35 (standard) | Adds 0.1 km × 10.50 |
| D016 | 100 | 750.50 | 35 (standard) | Beyond 80 km band |

**For LARGE vehicle (40 THB starting fare)**: Same distance bands, add 5 THB to each result.

### 3.2 Starting Fare Tests

| Test Case | vehicleCategory | Expected Starting Fare |
|---|---|---|
| SF001 | STANDARD | 35.00 THB |
| SF002 | LARGE | 40.00 THB |
| SF003 | INVALID | Error/validation failure |

### 3.3 Distance Band Edge Cases

| Test | distanceKm | Expected |
|---|---|---|
| DB001 | exactly 10.00 | At boundary between band 1 and band 2 |
| DB002 | 10.001 | Just into band 2 |
| DB003 | exactly 20.00 | At boundary between band 2 and band 3 |
| DB004 | 39.999 | Just before band 4 |
| DB005 | 40.000 | At boundary between band 3 and band 4 |

## 4. Traffic Time Tests

### 4.1 Traffic Fare Tests

| Test Case | estimatedTrafficMinutes | Expected Traffic Fare (THB) | Description |
|---|---|---|---|
| T001 | 0 | 0.00 | No traffic delay |
| T002 | 1 | 3.00 | 1 minute at ≤ 6 km/h |
| T003 | 5 | 15.00 | 5 minutes at ≤ 6 km/h |
| T004 | 10 | 30.00 | 10 minutes at ≤ 6 km/h |
| T005 | 30 | 90.00 | 30 minutes at ≤ 6 km/h |
| T006 | -1 | Error | Invalid negative traffic duration |
| T007 | null/undefined | 0.00 | Missing traffic data → no charge |

### 4.2 Traffic Validation Tests

- TV001: Missing traffic minutes → trafficFare = 0 (no charge)
- TV002: Negative traffic minutes → validation error (depends on business rule)
- TV003: Very large traffic minutes (e.g., 480 = 8 hours) → calculates but may be unrealistic

## 5. Additional Charge Tests

### 5.1 Electronic Booking Charge

| Test Case | bookingEligible | Expected Booking Charge |
|---|---|---|
| A001 | true (APP booking) | 20.00 THB |
| A002 | false (walk-in) | 0.00 THB |
| A003 | false (phone without system) | 0.00 THB |

### 5.2 Airport Queue Charge

| Test Case | pickupLocationType | airportEligible | Expected Airport Charge |
|---|---|---|---|
| B001 | AIRPORT | true | 50.00 THB |
| B002 | STANDARD | false | 0.00 THB |
| B003 | RAILWAY_STATION | false | 0.00 THB |
| B004 | AIRPORT but not from designated queue | false | 0.00 THB |

*Note: Airport surcharge only applies when pickup is FROM the designated airport taxi waiting area, not merely because destination is an airport.*

### 5.3 Expressway Toll

| Test Case | tollAmount | Expected Handling |
|---|---|---|
| C001 | 55.00 (actual toll) | Added to breakdown, noted as "paid separately" |
| C002 | 0.00 | No toll charged |
| C003 | null | No toll information → 0.00 |

### 5.4 Multiple Eligible Charges

| Test | bookingEligible | airportEligible | tollAmount | Expected Total Additional |
|---|---|---|---|---|
| M001 | true | true | 55.00 | 20 + 50 + 55 = 125.00 THB |
| M002 | true | false | 0.00 | 20.00 THB |
| M003 | false | true | 55.00 | 55.00 THB |
| M004 | false | false | 0.00 | 0.00 THB |

## 6. Validation & Boundary Tests

### 6.1 Input Validation

| Test | Input | Expected Result |
|---|---|---|
| V001 | distanceKm = null | Error: "distanceKm is required" |
| V002 | distanceKm = -5 | Error: "distanceKm must be >= 0" |
| V003 | distanceKm = "abc" | Error: "distanceKm must be a number" |
| V004 | vehicleCategory = "MOTORCYCLE" | Error: "Invalid vehicle category" |
| V005 | vehicleCategory = "" | Error: "vehicleCategory is required" |
| V006 | tariffVersion = "NONEXISTENT" | Error: "Tariff not found" or fallback to default |
| V007 | pickupLat out of range (> 90 or < -90) | Error: "Invalid latitude" |
| V008 | pickupLng out of range (> 180 or < -180) | Error: "Invalid longitude" |

### 6.2 Tariff Validation

| Test | Condition | Expected Result |
|---|---|---|
| TV001 | No ACTIVE tariff for STANDARD | Error or use last valid tariff |
| TV002 | Expired tariff (effective_until passed) | Error/fallback to previous ACTIVE |
| TV003 | Future tariff (effective_from not yet reached) | Error/fallback to current ACTIVE |
| TV004 | Overlapping effective dates | Error, use last valid before overlap |

### 6.3 Decimal Precision Tests

| Test | Description |
|---|---|
| DP001 | Calculate 0.1 km × 6.50 = 0.65 THB (satang: 65) |
| DP002 | Cumulative small distances maintain precision |
| DP003 | Rounding at DLT rule: fractional ≤ 0.50 rounds down, > 0.50 rounds up |
| DP004 | Integer satang arithmetic: 3550 + 5850 + 3500 = 12900 = 129.00 THB (verify against 128.50 example) |

*Note: Verify DP004 against the spec example: 35 + 58.50 + 35.00 = 128.50 THB = 12850 satang. The integer satang sum should match.*

### 6.4 Duplicate Calculation Determinism

| Test | Description |
|---|---|
| DC001 | Same inputs → same output (deterministic) |
| DC002 | Same inputs 100 times → all outputs identical |
| DC003 | No state leakage between calculations |

## 7. Regression Tests

### 7.1 Confirm Unchanged Behavior

| Area | Test Reference |
|---|---|
| MOTO fare calculation | Existing MOTO tests unchanged |
| MOTO FairQueue | Existing FairQueue tests unchanged |
| TAXI booking lifecycle | Existing booking tests unchanged |
| Passenger payment | Existing payment tests unchanged |
| Driver payment | Existing driver payment tests unchanged |
| Points and commission | Existing points tests unchanged |
| Redis behavior | Existing Redis tests unchanged |

### 7.2 Integration Regression

- R001: Fare estimation called during trip offer creation → same interface
- R002: ServicePricingService.resolveEffectiveSync() → unchanged behavior
- R003: TaxiOffer.fare → populated from new TMFE estimate (if interface compatible)
- R004: No Redis key changes for existing fare policies

## 8. Test Count Summary

| Category | Number of Tests |
|---|---|
| Distance (D) | 16 tests (D001-D016) |
| Starting Fare (SF) | 3 tests (SF001-SF003) |
| Distance Boundary (DB) | 5 tests (DB001-DB005) |
| Traffic (T) | 7 tests (T001-T007) |
| Validation (V) | 8 tests (V001-V008) |
| Tariff (TV) | 4 tests (TV001-TV004) |
| Decimal Precision (DP) | 4 tests (DP001-DP004) |
| Duplicate Calculations (DC) | 3 tests (DC001-DC003) |
| Additional Charges (A) | 4 tests (A001-A003, B001-B004, C001-C003, M001-M004) |
| Regression (R) | 4 tests (R001-R004) |

**Total: 58 minimum unit tests**

## 9. Test Execution

### 9.1 Running Tests

```bash
# Run all TMFE tests
npm test -- --testPathPattern="fare|tariff"

# Run distance-specific tests
npm test -- --testPathPattern="distance"

# Run with coverage
npm test -- --coverage --testPathPattern="fare"

# Watch mode (development)
npm test -- --watch
```

### 9.2 Test Commands (package.json scripts)

Add to project's package.json:

```json
{
  "scripts": {
    "test:fare": "jest test/fare --verbose",
    "test:tariff": "jest test/tariff --verbose",
    "test:all": "jest --verbose",
    "test:coverage": "jest --coverage"
  }
}
```

### 9.3 CI Integration

- Add test suite to CI pipeline
- Fail build on any test failure
- Require 100% branch coverage for TMFE modules
- Publish test results as artifact

## 10. Acceptance Criteria Mapping

| # | Acceptance Criteria | Test Coverage |
|---|---|---|
| 1 | Progressive distance calculation is correct | D001-D016, DB001-DB005 |
| 2 | Starting fare is vehicle-category specific | SF001-SF003 |
| 3 | Traffic time is calculated separately | T001-T007 |
| 4 | Additional charges are conditional | A001-A003, B001-B004, M001-M004 |
| 5 | Tariff values are versioned | TV001-TV004 |
| 6 | Historical calculations are reproducible | DC001-DC003 |
| 7 | All money calculations are decimal-safe | DP001-DP004 |
| 8 | Route estimates are clearly identified as estimates | All tests include disclaimer verification |
| 9 | API responses provide a transparent fare breakdown | Breakdown field validation |
| 10 | Admin tariff changes require approval | Workflow tests (not unit tests, covered in integration) |
| 11 | All critical boundary tests pass | DB001-DB005, V001-V008, TV001-TV004 |
| 12 | Existing GOZIPP Core behavior remains unchanged | R001-R004 |

---
*Test Plan generated: 2026-12-13*
*Phase: PHASE 0 - Read-Only Audit*
*Awaiting: APPROVE GOZIPP TAXI METER ENGINE IMPLEMENTATION*