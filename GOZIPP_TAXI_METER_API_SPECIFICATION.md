# GOZIPP Taxi Meter Fare Engine - API Specification

## 1. Purpose

Define the REST API endpoints and request/response schemas for the Taxi Meter Fare Calculation Engine (TMFE) R1.0, providing programmatic access to fare estimation services.

## 2. Base Path

```
GET /api/fare/estimate
```

All fare estimation endpoints prefix with `/api/fare`.

## 3. Endpoints

### 3.1 POST /api/fare/estimate

Calculate a taxi meter fare estimate.

#### 3.1.1 Request

```json
{
  "pickupLat": 13.7563,
  "pickupLng": 100.5018,
  "destLat": 13.7650,
  "destLng": 100.5100,
  "vehicleCategory": "STANDARD",
  "bookingChannel": "APP",
  "pickupLocationType": "STANDARD",
  "estimatedTrafficMinutes": 5,
  "selectedRouteId": "route_123",
  "tariffVersion": "BANGKOK_TAXI_2024"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| pickupLat | number | Yes | Origin latitude in decimal degrees |
| pickupLng | number | Yes | Origin longitude in decimal degrees |
| destLat | number | Yes | Destination latitude in decimal degrees |
| destLng | number | Yes | Destination longitude in decimal degrees |
| vehicleCategory | enum | Yes | STANDARD \| LARGE |
| bookingChannel | enum | Yes | APP \| PHONE \| WALK_IN |
| pickupLocationType | enum | Yes | AIRPORT \| STANDARD \| RAILWAY_STATION |
| estimatedTrafficMinutes | number | No | Estimated traffic delay (minutes); omit for 0 |
| selectedRouteId | string | No | Identifier for selected route (if multiple) |
| tariffVersion | string | No | Tariff version to use; uses default if omitted |

#### 3.1.2 Response

```json
{
  "fareType": "METER_ESTIMATE",
  "currency": "THB",
  "vehicleCategory": "STANDARD",
  "tariffVersion": "BANGKOK_TAXI_2024",
  "distanceKm": 15.0,
  "estimatedTrafficMinutes": 5,
  "breakdown": {
    "startingFare": 35.00,
    "distanceFare": 93.50,
    "trafficFare": 15.00,
    "bookingCharge": 0.00,
    "airportCharge": 0.00,
    "expresswayToll": 0.00,
    "otherCharges": 0.00
  },
  "estimatedTotal": 143.50,
  "isGuaranteedFare": false,
  "disclaimer": "Estimated taxi meter fare. Actual fare is determined by the approved physical taxi meter installed in the vehicle."
}
```

| Field | Type | Description |
|---|---|---|
| fareType | string | Always "METER_ESTIMATE" |
| currency | string | Currency code (THB) |
| vehicleCategory | string | Vehicle category used in calculation |
| tariffVersion | string | Tariff version applied |
| distanceKm | number | Calculated route distance |
| estimatedTrafficMinutes | number | Traffic time used in calculation |
| breakdown | object | Detailed fare breakdown |
| estimatedTotal | number | Sum of all charges (THB) |
| isGuaranteedFare | boolean | Always false for meter estimates |
| disclaimer | string | Must display regulatory disclaimer |

#### 3.1.3 Breakdown Object Fields

| Field | Type | Description |
|---|---|---|
| startingFare | number | Base fare (35 THB standard / 40 THB large) |
| distanceFare | number | Progressive distance-based fare (THB) |
| trafficFare | number | Time-based charge when speed ≤ 6 km/h (THB) |
| bookingCharge | number | Electronic booking fee (20 THB if applicable) |
| airportCharge | number | Airport queue surcharge (50 THB if applicable) |
| expresswayToll | number | Actual toll amount (paid separately) |
| otherCharges | number | Other legally verified charges (THB) |

### 3.2 GET /api/fare/tariff

Retrieve current active tariff configuration.

#### 3.2.1 Query Parameters

| Parameter | Type | Required | Description |
|---|---|---|---|
| vehicleCategory | enum | No | Filter by STANDARD or LARGE |
| jurisdiction | string | No | Filter by geographic area |

#### 3.2.2 Response

```json
{
  "activeTariff": {
    "tariffId": "BANGKOK_TAXI_2024",
    "tariffName": "Bangkok Taxi 2024",
    "jurisdiction": "BANGKOK_METRO",
    "vehicleCategory": "STANDARD",
    "startingFare": 35.00,
    "distanceBands": [
      {"fromKm": 1, "toKm": 10, "ratePerKm": 6.50},
      {"fromKm": 10, "toKm": 20, "ratePerKm": 7.00},
      {"fromKm": 20, "toKm": 40, "ratePerKm": 8.00},
      {"fromKm": 40, "toKm": 60, "ratePerKm": 8.50},
      {"fromKm": 60, "toKm": 80, "ratePerKm": 9.00},
      {"fromKm": 80, "toKm": null, "ratePerKm": 10.50}
    ],
    "trafficRatePerMinute": 3.00,
    "approvalStatus": "ACTIVE",
    "effectiveFrom": "2024-01-01",
    "effectiveUntil": null,
    "sourceReference": "กฎกระทรวงกำหนดอัตราค่าจ้างบรรทุกคนโดยสารสำหรับรถยนต์สาธารณะ พ.ศ. 2565",
    "sourceDocumentVersion": "1.0"
  },
  "pendingTariffs": [...],
  "historicalTariffs": [...]
}
```

### 3.3 GET /api/fare/breakdown

Calculate fare breakdown without returning total (for display purposes).

Same request as POST /api/fare/estimate, but response only contains breakdown object.

#### 3.3.2 Response

```json
{
  "breakdown": {
    "startingFare": 35.00,
    "distanceFare": 93.50,
    "trafficFare": 15.00,
    "bookingCharge": 0.00,
    "airportCharge": 0.00,
    "expresswayToll": 0.00,
    "otherCharges": 0.00
  },
  "distanceKm": 15.0,
  "estimatedTrafficMinutes": 5
}
```

## 4. Error Responses

| Status | Code | Message | Conditions |
|---|---|---|---|
| 400 | INVALID_INPUT | Required fields missing or invalid format | Missing pickup/dest coordinates, invalid vehicle category |
| 400 | NEGATIVE_DISTANCE | Distance cannot be negative | pickupLat/pickupLng or destLat/destLng result in negative distance |
| 404 | TARIFF_NOT_FOUND | No active tariff for requested vehicle category | No ACTIVE tariff exists for STANDARD or LARGE |
| 422 | VALIDATION_FAILED | Input validation failed | Invalid enum values, out-of-range parameters |
| 500 | CALCULATION_ERROR | Internal calculation error | Invalid distance band traversal, arithmetic overflow |

## 5. Response Headers

| Header | Value | Description |
|---|---|---|
| X-Tarrif-Version | string | Tariff version used for this calculation |
| X-Calculation-Timestamp | ISO-8601 | When the calculation was performed |
| X-Disclaimer-Present | boolean | Always true for meter estimates |

## 6. Rate Limits

- Default: 60 requests per minute per IP
- Burst: 10 requests per 10 seconds per IP

## 7. Versioning

- API version: v1 (current specification)
- Tariff version: Independent from API version (e.g., BANGKOK_TAXI_2024, BANGKOK_TAXI_2025)
- Backward compatibility: API v1 remains stable; tariff versions can be added/removed

---
*Specification generated: 2026-12-13*
*Phase: PHASE 0 - Read-Only Audit*
*Awaiting: APPROVE GOZIPP TAXI METER ENGINE IMPLEMENTATION*