# GOZIPP Taxi Meter Fare Engine - Admin UX Specification

## 1. Purpose

Define the administrative user interface specifications for tariff governance and fare calculation management in the TMFE R1.0 system.

## 2. Admin Dashboard Overview

### 2.1 Tariff Management Page

**URL**: `/admin/fare/tariffs`

**Purpose**: View, create, and manage tariff versions for Bangkok taxi meter fares.

#### 2.1.1 Layout

| Section | Description |
|---|---|
| Active Tariff Card | Shows current ACTIVE tariff with key metrics |
| Tariff Version History | List of all DRAFT/PENDING_APPROVAL/ACTIVE/SUPERSEDED/REJECTED versions |
| Create New Tariff | Button to start tariff creation workflow |
| Bulk Actions | Select multiple tariffs for approval/rejection |

#### 2.1.2 Active Tariff Card

| Field | Description |
|---|---|
| Tariff Name | "Bangkok Taxi 2024" |
| Vehicle Category | STANDARD / LARGE |
| Starting Fare | 35.00 THB / 40.00 THB |
| Traffic Rate | 3.00 THB/minute |
| Effective Date | 2024-01-01 – Present |
| Source Document | "กฎกระทรวง..." version 1.0 |
| Approval Status | ACTIVE (approved by SUPER_ADMIN) |
| Change Summary | Initial regulation-based tariff |

#### 2.1.3 Tariff Version List

| Column | Description |
|---|---|
| Version | tariff_id (e.g., BANGKOK_TAXI_2024) |
| Name | Human-readable name |
| Status | DRAFT / PENDING_APPROVAL / ACTIVE / SUPERSEDED / REJECTED |
| Vehicle Category | STANDARD / LARGE |
| Starting Fare | THB |
| Effective From | Date |
| Effective Until | Date (if superseded) |
| Approved By | Admin name |
| Created At | Timestamp |
| Actions | View / Edit / Approve / Reject |

#### 2.1.4 Create New Tariff Workflow

```
Step 1: Basic Info
  - tariff_name: input
  - jurisdiction: dropdown [BANGKOK_METRO]
  - vehicle_category: radio [STANDARD, LARGE]
  - source_reference: input (regulatory document ref)
  - source_document_version: input

Step 2: Fare Configuration
  - starting_fare: number input (THB)
  - distance_bands: table editor
    * from_km, to_km, rate_per_km rows
    * Add/remove band buttons
  - traffic_rate_per_minute: number input (default 3.00)
  - additional_charge_rules:accordion
    * charge_type: dropdown [BOOKING, AIRPORT, TOLL, OTHER]
    * condition: text input (legal condition)
    * amount: number input (THB)
    * Add row button

Step 3: Effective Dates
  - effective_from: date picker
  - effective_until: date picker (optional, for time-limited tariffs)
  - make_active: checkbox with warning
    "This tariff will become ACTIVE immediately. SUPER_ADMIN approval required for fee changes."

Step 4: Review & Submit
  - Summary of all changes
  - Submit for approval workflow
```

#### 2.1.5 Tariff Editing Restrictions

- **DRAFT** tariffs can be edited freely
- **PENDING_APPROVAL** tariffs cannot be edited; must be approved or rejected
- **ACTIVE** tariffs cannot be directly edited; must create new version
- **SUPERSEDED** tariffs are read-only (historical reference)
- **REJECTED** tariffs are read-only (lesson learned)

- **SUPER_ADMIN** required for:
  - Fee/commission changes (starting_fare, rate_per_km)
  - Traffic rate changes
  - Additional charge amount changes
- **ADMIN** can manage DRAFT and PENDING_APPROVAL tariffs within their scope

### 2.2 Fare Calculation Preview

**URL**: `/admin/fare/preview`

**Purpose**: Administrators can input parameters and see calculated fare results before approving a new tariff.

#### 2.2.1 Preview Form

| Field | Type | Description |
|---|---|---|
| distanceKm | number input | Route distance in km |
| vehicleCategory | radio | STANDARD / LARGE |
| tariffVersion | display only | Which tariff version to use |
| estimatedTrafficMinutes | number input | Traffic delay in minutes |
| bookingCharge | checkbox | Enable 20 THB booking fee |
| airportCharge | checkbox | Enable 50 THB airport queue fee |

#### 2.2.2 Preview Results Display

```
Fare Estimate for 15.0 km (STANDARD, 5 min traffic)

Breakdown:
├── Starting fare:    35.00 THB
├── Distance fare:    93.50 THB (1-10km × 6.50 + 10-15km × 7.00)
├── Traffic fare:     15.00 THB (5 min × 3.00/min)
├── Booking charge:   0.00 THB (not applicable)
├── Airport charge:   0.00 THB (not applicable)
└── Expressway toll:  0.00 THB (not applicable)

─────────────────────────────────────
Total estimated:    143.50 THB

Disclaimer: Estimated fare. Actual fare from physical meter.
```

### 2.3 Audit Log Page

**URL**: `/admin/fare/audit-log`

**Purpose**: View all tariff changes and fare calculations for compliance and debugging.

#### 2.3.1 Filter Options

| Filter | Description |
|---|---|
| Date range | Start/end date for audit period |
| Tariff ID | Filter by specific tariff |
| Action type | CREATE / UPDATE / APPROVE / REJECT / DELETE |
| Admin user | Filter by who made the change |
| Vehicle category | Filter by STANDARD / LARGE |

#### 2.3.2 Audit Log Entry

| Field | Description |
|---|---|
| Timestamp | When the change occurred |
| Admin user | Who made the change |
| Action | CREATE / UPDATE / APPROVE / REJECT |
| Tariff ID | Which tariff was affected |
| Changes | JSON diff of what changed |
| Previous version | Tariff ID before change |
| New version | Tariff ID after change |
| Reason | Free text explanation |
| IP address | Source of the change |
| User agent | Browser/CLI used |

#### 2.3.3 Export

- Button to export audit log as CSV/JSON
- Retention policy: Keep indefinitely for compliance

### 2.4 Tariff Approval Workflow

#### 2.4.1 Workflow States

```
DRAFT → PENDING_APPROVAL → ACTIVE (or REJECTED)
                          ↓
                      SUPERSEDED (when new tariff approved)
```

#### 2.4.2 Approval Process

1. Admin creates tariff → saves as **DRAFT**
2. Admin clicks "Submit for Approval"
   - Tariff moves to **PENDING_APPROVAL**
   - Notification sent to SUPER_ADMIN (for fee changes) or ADMIN (for non-fee changes)
3. SUPER_ADMIN reviews:
   - Views fare preview for representative routes
   - Verifies regulatory compliance
   - Clicks **Approve** → tariff becomes **ACTIVE**
   - Clicks **Reject** → tariff returns to **DRAFT** with rejection reason
4. If approved, all existing trips continue using previous tariff
   - New trips use the new ACTIVE tariff
   - Historical trips retain original tariff version

#### 2.4.3 Approval Requirements

| Change Type | Required Role | Reason |
|---|---|---|
| Starting fare change | SUPER_ADMIN | Fee adjustment affects driver earnings |
| Rate per km change | SUPER_ADMIN | Direct fare impact |
| Traffic rate change | SUPER_ADMIN | Meter regulation change |
| Additional charge amounts | SUPER_ADMIN | Legal verification required |
| Vehicle category addition | ADMIN | Non-fee structural change |
| Effective date change | ADMIN | Schedule adjustment |
| Source document update | ADMIN | Reference update only |

#### 2.4.4 Approval UI

```
[ SUPER_ADMIN Review Panel ]

Tariff: BANGKOK_TAXI_2024_v2
Action: Approve / Reject
Reason: text input (required for rejection)

Changes summary:
- Starting fare: 35.00 → 36.00 THB (+2.86%)
- Traffic rate: 3.00 → 3.00 THB/min (no change)
- Distance bands: unchanged

Representative route preview:
15 km, STANDARD: 143.50 THB (was 141.00 THB)
20 km, STANDARD: 182.00 THB (was 178.50 THB)

Regulatory compliance: 
✓ Matches Ministerial Regulation XXXX
✓ Source document: กฎกระทรวง... พ.ศ. 2565 v1.1
✓ GP 0% governance maintained

[ Approve ] [ Reject ] [ Cancel ]
```

### 2.5 User Roles & Permissions

| Role | Tariff Management | Fare Preview | Audit Log | Approval |
|---|---|---|---|---|
| SUPER_ADMIN | Full access | Full access | Full access | All approvals |
| ADMIN | Create DRAFT, edit DRAFT/PENDING | Full access | Full access | Non-fee changes only |
| VIEWER | Read-only | Read-only | Read-only | None |

### 2.6 Mobile/Responsive Design

- Dashboard accessible on tablets (min 768px) and desktops (min 1024px)
- Mobile access: read-only view of active tariff and recent audit entries
- Touch-friendly for band editing on tablets

### 2.7 Help & Documentation

- Inline help tooltips on all configuration fields
- "What does this mean?" links for regulatory terms
- Link to official DLT fare verification page
- Contact information for tariff regulation questions

---
*Admin UX Specification generated: 2026-12-13*
*Phase: PHASE 0 - Read-Only Audit*
*Awaiting: APPROVE GOZIPP TAXI METER ENGINE IMPLEMENTATION*