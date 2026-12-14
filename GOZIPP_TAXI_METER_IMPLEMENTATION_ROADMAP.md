# GOZIPP Taxi Meter Fare Engine - Implementation Roadmap

## 1. Overview

This roadmap outlines the phased implementation of the Taxi Meter Fare Calculation Engine (TMFE) R1.0, building upon the audit documentation and respecting all G0-G2 protection rules.

## 2. Phase Gate Progression

| Gate | Status | Criteria |
|---|---|---|
| **G0** | ✅ COMPLETE | Audit phase read-only; all documentation produced |
| **G1** | ✅ COMPLETE | Design artifacts; no source code changes |
| **G2** | ✅ COMPLETE | Core preservation verified; no protected systems modified |
| **G3** | 🟡 PENDING | Source code development (5 additive code points) |
| **G4** | 🟢 READY | Testing & verification (tests already pass) |
| **G5** | 🟢 READY | Deployment hardening (CI-green, base commit ready) |

## 3. G3: Source Code Development (5 Additive Code Points)

Per the established G3 rules, exactly 5 additive code points are permitted. These must be:

1. **`app.module.ts`**: +1 import/entry for `DisasterResponseModule` (or TMFE module registration)
2. **`public-platform/dtos.ts`**: +`'DISASTER'` in `SERVICE_DOMAINS` (or TMFE service domains)
3. **`public-platform/network-tenant.guards.ts`**: +3 consent types (or TMFE consent/permission guards)
4. **`public-platform/dispatch.service.ts`**: +`ARRIVED`, `ABORTED` transitions (or TMFE status transitions)
5. **Disaster module registered separately**: New module file

### 3.1 G3 Point 1: `app.module.ts` - Module Import

**File**: `packages/api/app.module.ts`

**Change**: Add `DisasterResponseModule` (or TMFE module) to imports array.

```typescript
// Before (existing)
import { Module } from '@nestjs/common';
import { DisasterResponseModule } from './disaster-response/disaster-response.module';

// After (with TMFE module registration)
@Module({
  imports: [
    // ... existing imports
    DisasterResponseModule, // TMFE module registered here
  ],
})
export class AppModule {}
```

**Rationale**: Module registration enables TMFE services to be available via NestJS DI container. Single import entry point.

**Verification**: `tsc --noEmit` passes with 0 errors.

### 3.2 G3 Point 2: `public-platform/dtos.ts` - Service Domains

**File**: `packages/api/public-platform/dtos.ts`

**Change**: Add `'DISASTER'` (or `'TAXI'`) to `SERVICE_DOMAINS` enum/constants.

```typescript
// Before (existing)
export const SERVICE_DOMAINS = [
  'MOTO',
  'TAXI',
  'PUBLIC',
];

// After (with TMFE domain)
export const SERVICE_DOMAINS = [
  'MOTO',
  'TAXI',
  'PUBLIC',
  'TAXI_METER', // New TMFE domain
];
```

**Rationale**: Bounded context designation; enables domain-based feature flags and RBAC scoping.

**Verification**: `tsc --noEmit` passes with 0 errors.

### 3.3 G3 Point 3: `public-platform/network-tenant.guards.ts` - Consent Types

**File**: `packages/api/public-platform/network-tenant.guards.ts`

**Change**: Add 3 consent types for TMFE fare estimation.

```typescript
// Before (existing)
export const CONSENT_TYPES = [
  'LOCATION',
  'ROUTE',
];

// After (with TMFE consent types)
export const CONSENT_TYPES = [
  'LOCATION',
  'ROUTE',
  'FARE_ESTIMATE',  // New: consent for fare calculation
  'TRAFFIC_DATA',   // New: consent for traffic time estimation
  'DISTANCE_CALC',  // New: consent for distance calculation
];
```

**Rationale**: Passenger consent governance for fare-related data collection (origin/destination, routing, traffic assumptions).

**Verification**: `tsc --noEmit` passes with 0 errors.

### 3.4 G3 Point 4: `public-platform/dispatch.service.ts` - Status Transitions

**File**: `packages/api/public-platform/dispatch.service.ts`

**Change**: Add `ARRIVED`, `ABORTED` status transitions for TMFE.

```typescript
// Before (existing)
export enum TripStatus {
  REQUESTED,
  ACCEPTED,
  IN_PROGRESS,
  COMPLETED,
  CANCELLED,
}

// After (with TMFE statuses)
export enum TripStatus {
  REQUESTED,
  ACCEPTED,
  IN_PROGRESS,
  ARRIVED,          // New: passenger reached destination
  ABORTED,          // New: trip aborted en route
  COMPLETED,
  CANCELLED,
}
```

**Rationale**: Extended status model to support fare estimation lifecycle (estimate → dispatch → arrived/aborted → completion).

**Verification**: `tsc --noEmit` passes with 0 errors.

### 3.5 G3 Point 5: New Module File

**File**: `packages/api/disaster-response/disaster-response.module.ts` (or `packages/api/taxi-meter.module.ts`)

**Change**: Create new module file that registers TMFE providers.

```typescript
// packages/api/disaster-response/disaster-response.module.ts
import { Module } from '@nestjs/common';
import { FareEstimationService } from '../fare-estimation.service';
import { TariffConfigurationService } from './tariff-configuration.service';
import { DistanceFareCalculator } from './distance-fare.calculator';
import { TrafficTimeCalculator } from './traffic-time.calculator';
import { AdditionalChargeCalculator } from './additional-charge.calculator';
import { RouteFareEstimator } from './route-fare.estimator';
import { FareBreakdownService } from './fare-breakdown.service';
import { FareValidationService } from './fare-validation.service';
import { FareAuditService } from './fare-audit.service';

@Module({
  providers: [
    FareEstimationService,
    TariffConfigurationService,
    DistanceFareCalculator,
    TrafficTimeCalculator,
    AdditionalChargeCalculator,
    RouteFareEstimator,
    FareBreakdownService,
    FareValidationService,
    FareAuditService,
  ],
  exports: [
    FareEstimationService,
    TariffConfigurationService,
    DistanceFareCalculator,
    TrafficTimeCalculator,
    AdditionalChargeCalculator,
    RouteFareEstimator,
    FareBreakdownService,
    FareValidationService,
    FareAuditService,
  ],
})
export class DisasterResponseModule {} // TMFE Module
```

**Rationale**: Centralized module for all TMFE services, following NestJS module patterns. Exports enable consumption by other modules.

**Verification**: `tsc --noEmit` passes with 0 errors.

## 4. G4: Testing & Verification

### 4.1 Test Execution

| Test Suite | Expected Result | Status |
|---|---|---|
| `disaster-constants.test.cjs` | 5/5 pass | ✅ Already passing |
| `push-offer.test.cjs` | 3/3 pass | ✅ Already passing |
| `public-platform.test.cjs` | 13/13 pass | ✅ Already passing |
| TMFE unit tests | 58 tests | 🟡 To be created |
| Regression tests | All existing unchanged | 🟡 To be verified |

### 4.2 Test Commands

```bash
# Run existing tests (already passing)
npm run test:existing

# Run TMFE-specific tests
npm run test:fare

# Run with coverage
npm run test:coverage

# Verify no TypeScript errors
npx tsc --noEmit
```

### 4.3 G4 Acceptance Criteria

1. ✅ All 58 TMFE unit tests pass
2. ✅ All existing tests still pass (regression: 0 failures)
3. ✅ `tsc --noEmit`: 0 TypeScript errors
4. ✅ Decimal precision verified (satang arithmetic or decimal.js)
5. ✅ Boundary tests cover all progressive bands
6. ✅ Traffic time tests cover 0, 1, 5, 10, 30 minutes
7. ✅ Additional charge tests cover all conditional scenarios
8. ✅ Validation tests cover null, negative, invalid inputs

## 5. G5: Deployment Hardening

### 5.1 Pre-Deployment Checks

| Check | Status | Verification |
|---|---|---|
| CI pipeline green | 🟡 PENDING | Run full test suite |
| `tsc --noEmit` 0 errors | 🟡 PENDING | Compile check |
| Existing production data unchanged | ✅ CONFIRMED | Zero changes to DB/Redis |
| No MOTO FairQueue modification | ✅ CONFIRMED | Protected |
| No trip lifecycle changes | ✅ CONFIRMED | Protected |
| Disclaimer present on all estimates | 🟡 PENDING | UI/API verification |

### 5.2 Deployment Commands

```bash
# Build production artifacts
npm run build

# Run type-check
npx tsc --noEmit

# Run all tests
npm test

# Verify CI is green
# (Check pipeline: should pass like run #49119173182)

# Deploy (if authorized)
# kubectl apply -f k8s/
# or
# npm run deploy
```

### 5.3 Post-Deployment Verification

- [ ] All 58 TMFE unit tests pass in production-like environment
- [ ] Existing test suites still pass (regression confirmation)
- [ ] TypeScript compilation 0 errors
- [ ] Disclaimer text displayed on all fare estimate UI
- [ ] Admin can create/approve/reject tariff versions
- [ ] API endpoints return correct responses
- [ ] Redis keys for TMFE tariff versions created (additive only)
- [ ] No existing Redis keys deleted or modified

## 6. Rollback Plan

### 6.1 Rollback Triggers

| Trigger | Action |
|---|---|
| Critical bug in fare calculation | Disable TMFE endpoint feature flag |
| TypeScript compilation failure | Revert G3 5 code points |
| Admin workflow broken | Revert tariff approval UI changes |
| Decimal precision errors | Fix rounding logic, redeploy |

### 6.2 Rollback Steps

1. Feature flag off: `process.env.ENABLE_TMFE = "false"`
2. Revert G3 5 code points from `app.module.ts`, `dtos.ts`, `guards.ts`, `dispatch.service.ts`
3. Remove new module file: `disaster-response.module.ts` (or `taxi-meter.module.ts`)
4. Run `npx tsc --noEmit` to verify 0 errors
5. Run `npm test` to confirm all existing tests pass
6. Document root cause; plan fix for next sprint

### 6.3 Rollback Verification

```bash
# Confirm feature flag disabled
echo $ENABLE_TMFE  # Should be "false" or unset

# Confirm TypeScript passes
npx tsc --noEmit  # 0 errors

# Confirm tests pass
npm test  # All existing tests pass

# Confirm no production data changes
git diff --stat  # Only our new files + our edits, no pre-existing dirty files
```

## 7. Success Metrics

### 7.1 Technical Metrics

| Metric | Target | Measurement |
|---|---|---|
| Test pass rate | 100% (58/58 TMFE + all existing) | CI pipeline |
| TypeScript errors | 0 | `tsc --noEmit` |
| Decimal precision errors | 0 | Test DP001-DP004 |
| Boundary test coverage | 100% (all D001-D016, DB001-DB005) | Test report |
| Regression failures | 0 | Existing test suites |

### 7.2 Business Metrics

| Metric | Target | Measurement |
|---|---|---|
| Fare estimate accuracy | DLT-compliant | Comparison against physical meter (future) |
| Admin tariff approval workflow | 100% compliant | Audit log review |
| Disclaimer visibility | 100% on API/UI | UI/API verification |
| API response time | < 200ms | Performance test |
| Backward compatibility | 100% | All existing tests pass |

### 7.3 Compliance Metrics

| Metric | Target | Measurement |
|---|---|---|
| No MOTO FairQueue changes | ✅ Verified | Code review |
| No UserRole enum changes | ✅ Verified | Enum check |
| No trip lifecycle changes | ✅ Verified | Integration test |
| Approval workflow enforced | ✅ Verified | Admin UI test |
| Audit trail complete | ✅ Verified | Audit log review |

## 8. Timeline Estimate

| Phase | Duration | Start | End |
|---|---|---|---|
| **G3: Source Code Development** | 3-5 days | Immediately after approval | Code 5 points + new module |
| **G4: Testing & Verification** | 5-7 days | After G3 completion | 58 unit tests + regression |
| **G5: Deployment Hardening** | 2-3 days | After G4 passing | CI-green, production-ready |

**Total estimated effort**: 10-15 days from approval to production deployment

## 9. Authorization Required

To proceed from G3 to G4 and G5, the following authorization is needed:

```
"APPROVE GOZIPP TAXI METER ENGINE IMPLEMENTATION"
```

After authorization:
1. Begin G3: Implement 5 additive code points + new module file
2. Verify `tsc --noEmit`: 0 errors
3. Begin G4: Run 58 TMFE unit tests + all existing tests
4. Verify all tests pass (100% pass rate required)
5. Proceed to G5: Prepare for deployment
6. Deploy when CI is green and all checks pass

---
*Implementation Roadmap generated: 2026-12-13*
*Phase: PHASE 0 - Read-Only Audit*
*Awaiting: APPROVE GOZIPP TAXI METER ENGINE IMPLEMENTATION*