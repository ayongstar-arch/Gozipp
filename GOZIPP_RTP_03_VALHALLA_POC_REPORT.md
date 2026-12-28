# GOZIPP RTP — Phase 1: Valhalla Isolated Routing POC Report

**Document ID:** GOZIPP-RTP-003
**Gate:** G3 (Isolated Routing POC)
**Authorization:** Implementation approved (Docker/Valhalla only; no GOZIPP source code touched)
**Date:** 2026-12-14
**Status:** 🟡 Delivered — awaiting sign-off

> All performance figures below are **VERIFIED** by direct measurement on the host described in §1.
> No mock, no projection unless explicitly labeled.

---

## 1. Test Environment (VERIFIED)

| Item | Value |
|------|-------|
| Host OS | Windows (Docker Desktop, WSL2 backend) |
| Host RAM | 15.4 GB |
| Docker engine RAM | 10.69 GiB |
| Free disk at start | 5.8 GB (C:) |
| Valhalla image | `ghcr.io/valhalla/valhalla-scripted:latest` |
| Valhalla version | **3.9.3** (`3.9.3-e04573164`) |
| Service threads | 4 (Bangkok) / 6 (Thailand) |
| Tile build flags | `build_tar=False`, `build_admins=False`, `build_time_zones=False`, `build_elevation=False` |

> Note: `mapbox/valhalla` no longer exists on Docker Hub; official image moved to GHCR.

---

## 2. Data Sets & Build Results (VERIFIED)

| Dataset | PBF size | Tiles size | Build time | Notes |
|---------|---------:|-----------:|-----------:|-------|
| Bangkok metro (BBBike extract) | 41.5 MB | **180.5 MB** | ~200 s | central BKK bbox test |
| **Thailand (full)** (Geofabrik) | 316.2 MB | **1,378.2 MB (~1.38 GB)** | **~12 min** | nationwide |

- Tile/PBF ratio ≈ **3.4× – 4.4×**.
- Full Thailand build fits comfortably on ~5 GB free disk; no cache prune required.

---

## 3. Memory Footprint at Serve Time (VERIFIED — CRITICAL)

| Container | Tiles | **RAM at serve (docker stats)** |
|-----------|------:|--------------------------------:|
| Bangkok | 180 MB | **1.16 GiB** |
| **Thailand** | 1.38 GB | **5.47 GiB** |

> ⚠️ **The full Thailand graph alone consumes ~5.5 GiB RAM.**
> This is the single most important sizing finding of the POC.

---

## 4. Route Latency — Urban Trips (VERIFIED)

Realistic intra-city trips (~20 km average) across 10 cities
(Bangkok, Chiang Mai, Phuket, Khon Kaen, Hat Yai, Korat, Udon Thani, Surat Thani, Chiang Rai, Pattaya).
100 requests per profile.

| Profile | P50 | P90 | P95 | P99 | max |
|---------|----:|----:|----:|----:|----:|
| Car (`auto`) | 57 ms | 114 ms | **133 ms** | 178 ms | 248 ms |
| Motorcycle (`motorcycle`) | 56 ms | 116 ms | **136 ms** | 314 ms | 374 ms |

**Result vs RTP §13 (P95 ≤ 1500 ms, P99 ≤ 3000 ms): ✅ PASS with large margin (~10× headroom).**

---

## 5. Route Latency — Long-Haul Inter-City (VERIFIED, stress case)

Random cross-country pairs across the 10 cities (~864 km average).
100 requests per profile.

| Profile | OK | P50 | P90 | P95 | P99 |
|---------|:--:|----:|----:|----:|----:|
| Car (`auto`) | 90 | 238 ms | 821 ms | **1,507 ms** | 3,150 ms |
| Motorcycle (`motorcycle`) | 38 | 97 ms | 174 ms | 384 ms | 399 ms |

**Result vs RTP §13: ⚠️ Car marginally exceeds target at the 95th/99th percentile for ~860 km
cross-country trips** (1,507 ms vs 1,500 ms; 3,150 ms vs 3,000 ms).

- These are **not representative ride-hailing trips** (product trips are intra-city, §4).
- Motorcycle inter-city had 54 failures — expected: island access (Phuket) and
  motorway restrictions for motorcycle costing. Intra-city motorcycle routing is ✅.

---

## 6. Matrix (Sources→Targets) (VERIFIED)

| Test | Result |
|------|--------|
| 5×5 matrix, Bangkok area (~2–15 km legs) | min 168 ms, **p50 214 ms**, max 733 ms |
| 5×5 matrix, inter-city (BKK/CM/Phuket/Korat/Hat Yai) | ❌ HTTP 400: `Path distance exceeds max distance limit: 400000 meters` |

**Finding:** matrix is suitable for intra-city cost matrices; inter-city matrix requires
raising `max_matrix_distance` in `valhalla.json` (configurable, not a code change).

---

## 7. Functional Validation (VERIFIED)

- Service `available_actions`: `route, locate, sources_to_targets, optimized_route, isochrone,
  trace_route, trace_attributes, height, transit_available, expansion, centroid, status, tile`.
- Car + motorcycle costing both return valid `trip.summary` (distance/time).
- Health endpoint `GET /status` returns 200 with version.
- No OOM within Docker's 10.69 GiB engine limit (both containers ran together: 1.16 + 5.47 = 6.6 GiB).

---

## 8. Sizing Recommendation (PROPOSED)

| Resource | Measured need (full Thailand) | Recommendation |
|----------|------------------------------|----------------|
| **RAM** | 5.47 GiB graph + OS/service overhead | **≥ 8 GB** (do NOT run on 2 GB) |
| vCPU | build 6 threads OK; serve low CPU at idle | **2–4 vCPU** |
| Disk | ~1.4 GB tiles + 0.3 GB PBF (POC) | **≥ 20 GB SSD** (allow growth + tar + admins) |
| Build time | ~12 min Thailand, low CPU throughout | fine for CI/ops |

> ⚠️ The previously considered **M-Growth (2 vCPU / 2 GB RAM)** host is **NOT viable**
> for Valhalla (RAM is the hard blocker). A **≥8 GB RAM** instance is required.

---

## 9. Production Considerations (PROPOSED — not done in POC)

| Item | POC | Production |
|------|-----|------------|
| `build_tar` | `False` (saved disk) | `True` — faster tile loading / lower latency |
| `build_admins` | `False` | Likely `True` (admin/state lookups, fares, jurisdictions) |
| `build_time_zones` | `False` | `True` (timezone per edge) |
| `build_elevation` | `False` | Optional (only if elevation-aware pricing) |
| Matrix distance cap | default 400 km | tune per use case |
| Graph refresh | manual | scheduled weekly/monthly OSM updates |
| OSRM benchmark | not done | optional, per architecture doc |

---

## 10. Gate G3 Decision (PROPOSED)

| Criterion | Target | Measured | Verdict |
|-----------|--------|----------|---------|
| Route P95 (urban) | ≤ 1500 ms | 133–136 ms | ✅ PASS |
| Route P99 (urban) | ≤ 3000 ms | 178–314 ms | ✅ PASS |
| Build reproducibility | yes | yes (documented commands) | ✅ PASS |
| Fits feasible host | — | needs ≥8 GB RAM | ⚠️ CONDITIONAL |

**Recommendation: G3 = PASS (conditional)** — the routing engine meets latency targets with
~10× headroom on realistic trips. Gate is conditional on the production host being
**≥ 8 GB RAM** (the measured 5.47 GiB graph rules out the 2 GB plan).

**Next:** RTP Phase 2 (Traffic Engine) — requires separate approval, plus decisions on
traffic data source (driver GPS), retention/PDPA, and host resizing.

---

## 11. Reproduction Commands (VERIFIED)

```powershell
# 1. Build (Bangkok example; swap PBF + dir for Thailand)
docker run -d --name valhalla-thailand -p 8003:8002 ^
  -v C:\Users\acer\rtp-valhalla-thailand:/custom_files ^
  -e serve_tiles=True -e server_threads=6 -e build_tar=False ^
  -e build_admins=False -e build_time_zones=False -e build_elevation=False ^
  ghcr.io/valhalla/valhalla-scripted:latest build_tiles

# 2. Health
curl http://localhost:8003/status

# 3. Route
curl -X POST http://localhost:8003/route -H "Content-Type: application/json" -d "{\"locations\":[{\"lat\":13.75,\"lon\":100.50},{\"lat\":13.80,\"lon\":100.55}],\"costing\":\"auto\"}"
```

Benchmark scripts used: `bench.ps1` (Bangkok), `bench-nationwide.ps1`, `bench-realistic.ps1`
(located in `C:\Users\acer\rtp-valhalla-poc\`).

---

## 12. Artifacts / State Left on Host

| Path / Container | Purpose | Action needed |
|------------------|---------|---------------|
| Docker container `valhalla-poc` (`:8002`) | Bangkok | stop/remove when done |
| Docker container `valhalla-thailand` (`:8003`) | Thailand | keep for further tests or stop |
| `C:\Users\acer\rtp-valhalla-poc` (~200 MB) | Bangkok data + scripts | keep |
| `C:\Users\acer\rtp-valhalla-thailand` (~1.7 GB) | Thailand data | keep |

> No GOZIPP application source, database, Redis, or config was modified during this POC.
