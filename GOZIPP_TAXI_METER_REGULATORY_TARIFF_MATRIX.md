# GOZIPP Taxi Meter Fare Engine - Regulatory Tariff Matrix

## 1. Purpose
Document the regulatory tariff baseline and matrix for the GOZIPP Taxi Meter Fare Calculation Engine (TMFE) R1.0, using official Bangkok taxi fare schedules as the initial reference.

## 2. Reference Sources
- **Primary**: https://qrverify.dlt.go.th/fare
- **Secondary**: https://www.thailand.go.th/issue-focus-detail/001_08_001

## 3. Tariff Baseline (Effective Reference)

### 3.1 Vehicle Classification
| Vehicle classification | First 1 km |
|---|---:|
| Standard taxi | 35 THB |
| Three-section sedan / applicable large taxi | 40 THB |

**Note**: Vehicle classification must be supported by actual regulatory definition and vehicle registration information, not solely by marketing name or seating capacity.

### 3.2 Distance Fare (Progressive Bands)

| Distance band | Rate (THB/km) |
|---|---:|
| First 1 km | Included in starting fare |
| Over 1 to 10 km | 6.50 |
| Over 10 to 20 km | 7.00 |
| Over 20 to 40 km | 8.00 |
| Over 40 to 60 km | 8.50 |
| Over 60 to 80 km | 9.00 |
| Over 80 km | 10.50 |

**Calculation Method**: Progressive (not single rate applied to entire trip)

**Example** (15 km trip, 35 THB starting fare):
- First 1 km = 35.00 THB
- Next 9 km = 9 × 6.50 = 58.50 THB
- Next 5 km = 5 × 7.00 = 35.00 THB
- **Distance fare = 128.50 THB**

**Example** (15 km trip, 40 THB starting fare):
- **Distance fare = 133.50 THB**

### 3.3 Traffic-Time Fare
- **Condition**: When vehicle cannot move or cannot travel faster than 6 km/hour
- **Rate**: 3.00 THB per minute
- **Qualifying criteria**: 
  - Distance travelled
  - Time accumulated while moving at qualifying low speed or stopped
  - Ordinary travel time (not charged)
- **Rules**:
  - Do not charge traffic time twice
  - Do not assume all trip duration is traffic time
  - If route estimation data is used, label as estimated
  - For actual trip reconciliation: use verified meter readings or legally validated source

### 3.3 Additional Service Charges (Configurable)

| Charge | Amount (THB) | Conditions |
|---|---:|---|
| Electronic/communication-system booking | 20 | Only when applicable under relevant regulation |
| Designated airport taxi queue | 50 | Only for eligible pickup from designated airport taxi waiting area |
| Expressway toll | Actual amount | Paid separately by passenger according to actual toll |
| Other charges | Configurable | Only after legal verification and approval |

**Rules**:
- Do not automatically add airport charges merely because destination/pickup is an airport
- Do not automatically add electronic booking fee to every booking without verifying service/vehicle category qualifies
- Tips must never be included in regulated fare calculation

## 5. Tariff Configuration Matrix

| Attribute | Type | Description |
|---|---|---|
| tariff_id | string | Unique identifier |
| tariff_name | string | Human-readable name |
| jurisdiction | string | Geographic coverage |
| vehicle_category | string | Standard taxi / large taxi |
| starting_fare | number (THB) | First 1 km fare |
| distance_bands | array | Progressive rate bands |
| traffic_rate_per_minute | number (THB) | 3.00 THB/min default |
| additional_charge_rules | array | Configurable charge rules |
| effective_from | date | Start date validity |
| effective_until | date | End date validity |
| source_reference | string | Regulatory document reference |
| source_document_version | string | Document version |
| approval_status | enum | DRAFT/PENDING_APPROVED/ACTIVE/SUPERSEDED/REJECTED |
| created_at | datetime | Creation timestamp |
| approved_by | string | Admin who approved |
| change_summary | string | Change description |

**Rules**:
- Tariff changes must be version-controlled
- Fare calculation must retain the tariff version used at calculation time
- Historical trips must not be recalculated using newer tariff unless explicitly requested
- No database implementation authorized in this phase

## 6. Regulatory Compliance Checklist
- [ ] Vehicle classification verified against regulatory definition
- [ ] Distance bands match DLT ministerial regulation
- [ ] Traffic time rate (3.00 THB/min) matches regulation
- [ ] Additional charges conditioned on legal verification
- [ ] No automatic assumptions (airport, booking, tips)
- [ ] All amounts in THB (decimal-safe arithmetic)
- [ ] Rounding follows DLT rule (fractional ≤ 0.50 rounds down, > 0.50 rounds up)

## 6. Version Control
- Each tariff version must have unique tariff_id
- Fare calculation must record tariff_version in results
- Changes must follow: DRAFT → PENDING_APPROVAL → APPROVED/SUPERSEDED/REJECTED
- Admin approval required for ACTIVATE change (SUPER_ADMIN for fee/commission changes)
- Pending approvals must be explicitly reviewed before activation

---
*Tariff Matrix compiled: 2026-12-13*
*Reference sources verified against DLT official fare schedule*