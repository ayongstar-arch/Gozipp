import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import axios from 'axios';
import Redis from 'ioredis';
import { StationService } from './station.service';

export interface GeocodedPlace {
  name: string;
  address: string;
  lat: number;
  lng: number;
  category: string;
  source: 'STATION' | 'POPULAR' | 'CACHE' | 'NOMINATIM';
}

export interface ReverseGeocodeResult {
  road: string;
  district: string;
  shortAddress: string;
  displayName: string;
  lat: number;
  lng: number;
  source: 'CACHE' | 'NOMINATIM' | 'FALLBACK';
}

const GEOCODE_CACHE_TTL_SEC = 60 * 60 * 24 * 30; // 30 days
const GEOCODE_EMPTY_TTL_SEC = 60 * 10; // 10 minutes
const NOMINATIM_MIN_INTERVAL_MS = 1100; // Nominatim usage policy: max 1 req/sec
const NOMINATIM_TIMEOUT_MS = 3500;
const NOMINATIM_USER_AGENT = 'GoZipp-Mobility-Platform/1.0 (https://gozipp.app)';

const POPULAR_TH_PLACES: Array<{ name: string; address: string; lat: number; lng: number; category: string }> = [
  { name: 'สยามพารากอน (Siam Paragon)', address: 'ถนนพระราม 1 ปทุมวัน กรุงเทพฯ', lat: 13.7466, lng: 100.5348, category: '🛍️ ห้าง' },
  { name: 'เซ็นทรัลเวิลด์ (CentralWorld)', address: 'แยกราชประสงค์ ปทุมวัน กรุงเทพฯ', lat: 13.7468, lng: 100.5398, category: '🛍️ ห้าง' },
  { name: 'ไอคอนสยาม (ICONSIAM)', address: 'ถนนเจริญนคร คลองสาน กรุงเทพฯ', lat: 13.7267, lng: 100.5109, category: '🛍️ ห้าง' },
  { name: 'สนามบินสุวรรณภูมิ (BKK)', address: 'บางพลี สมุทรปราการ', lat: 13.69, lng: 100.7501, category: '✈️ สนามบิน' },
  { name: 'สนามบินดอนเมือง (DMK)', address: 'ถนนวิภาวดีรังสิต ดอนเมือง กรุงเทพฯ', lat: 13.9126, lng: 100.6067, category: '✈️ สนามบิน' },
  { name: 'สถานีกลางกรุงเทพอภิวัฒน์ (บางซื่อ)', address: 'จตุจักร กรุงเทพฯ', lat: 13.8033, lng: 100.5396, category: '🚆 รถไฟ' },
  { name: 'หมอชิต 2 (ขนส่งสายเหนือ)', address: 'ถนนกำแพงเพชร 2 จตุจักร กรุงเทพฯ', lat: 13.813, lng: 100.5487, category: '🚌 ขนส่ง' },
  { name: 'BTS อโศก / MRT สุขุมวิท', address: 'แยกอโศกมนตรี วัฒนา กรุงเทพฯ', lat: 13.7371, lng: 100.5604, category: '🚇 รถไฟฟ้า' },
  { name: 'โรงพยาบาลศิริราช', address: 'ถนนพรานนก บางกอกน้อย กรุงเทพฯ', lat: 13.7578, lng: 100.4852, category: '🏥 รพ.' },
  { name: 'เซ็นทรัลลาดพร้าว', address: 'ถนนพหลโยธิน จตุจักร กรุงเทพฯ', lat: 13.8166, lng: 100.5613, category: '🛍️ ห้าง' },
  { name: 'เมกาบางนา (Mega Bangna)', address: 'ถนนบางนา-ตราด บางพลี สมุทรปราการ', lat: 13.6461, lng: 100.6805, category: '🛍️ ห้าง' },
  { name: 'BTS ปากน้ำ / ตลาดปากน้ำ', address: 'อำเภอเมืองสมุทรปราการ สมุทรปราการ', lat: 13.5993, lng: 100.5998, category: '🚇 รถไฟฟ้า' },
];

@Injectable()
export class MapService {
  private readonly logger = new Logger(MapService.name);
  private lastNominatimAt = 0;
  private nominatimQueue: Promise<void> = Promise.resolve();

  constructor(
    @Optional() @Inject('REDIS_CLIENT') private readonly redis?: Redis,
    @Optional() private readonly stationService?: StationService,
  ) {}

  // Calculate Estimated Distance (Haversine * Traffic Factor)
  // Google Maps API is removed to align with "No Cost" concept and reduce API expenses.
  async getRoutingInfo(originLat: number, originLng: number, destLat: number, destLng: number) {
    const dist = this.haversine(originLat, originLng, destLat, destLng);

    // Win Motorcycle Heuristic:
    // Straight line distance * 1.4 (Road factor for winding roads/soi)
    const estimatedDist = dist * 1.4;

    return {
      distanceKm: estimatedDist,
      durationMins: Math.ceil(estimatedDist * 3), // Approx 20km/h speed in city (3 mins per km)
    };
  }

  /**
   * Cached Thailand geocoding: local Win stations & landmarks -> Redis (30d) -> queued Nominatim (<= 1 req/s).
   */
  async searchPlaces(rawQuery: string, limit = 6): Promise<GeocodedPlace[]> {
    const query = String(rawQuery || '').trim();
    if (query.length < 2) return [];
    const safeLimit = Math.min(10, Math.max(1, Number(limit) || 6));
    const norm = query.toLowerCase();

    const localResults = await this.findLocalMatches(norm, safeLimit);
    if (norm.length < 3 || localResults.length >= safeLimit) {
      return localResults.slice(0, safeLimit);
    }

    const cacheKey = `geo:search:th:${norm}`;
    const cached = await this.readCache<GeocodedPlace[]>(cacheKey);
    if (cached) {
      return this.mergeUniquePlaces(localResults, cached.map((p) => ({ ...p, source: 'CACHE' as const })), safeLimit);
    }

    const remote = await this.enqueueNominatim(async () => {
      const resp = await axios.get('https://nominatim.openstreetmap.org/search', {
        params: {
          format: 'json',
          q: query,
          countrycodes: 'th',
          limit: 5,
          addressdetails: 1,
          'accept-language': 'th',
        },
        headers: {
          Accept: 'application/json',
          'User-Agent': NOMINATIM_USER_AGENT,
        },
        timeout: NOMINATIM_TIMEOUT_MS,
      });
      const rows = Array.isArray(resp?.data) ? resp.data : [];
      return rows
        .map((item: any): GeocodedPlace | null => {
          const lat = Number(item?.lat);
          const lng = Number(item?.lon);
          const display = String(item?.display_name || '').trim();
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || !display) return null;
          return {
            name: display.split(',')[0].trim() || display,
            address: display,
            lat,
            lng,
            category: '📍 สถานที่',
            source: 'NOMINATIM',
          };
        })
        .filter((x: GeocodedPlace | null): x is GeocodedPlace => x !== null);
    });

    if (remote !== null) {
      await this.writeCache(cacheKey, remote, remote.length > 0 ? GEOCODE_CACHE_TTL_SEC : GEOCODE_EMPTY_TTL_SEC);
      return this.mergeUniquePlaces(localResults, remote, safeLimit);
    }

    return localResults.slice(0, safeLimit);
  }

  /**
   * Cached reverse geocoding rounded to 4 decimals (~11m grid) for 30 days.
   */
  async reverseGeocode(lat: number, lng: number): Promise<ReverseGeocodeResult> {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new BadRequestException('Invalid coordinates');
    }

    const gridLat = Number(lat.toFixed(4));
    const gridLng = Number(lng.toFixed(4));
    const cacheKey = `geo:rev:th:${gridLat.toFixed(4)}:${gridLng.toFixed(4)}`;

    const cached = await this.readCache<Omit<ReverseGeocodeResult, 'source'>>(cacheKey);
    if (cached) {
      return { ...cached, source: 'CACHE' };
    }

    const remote = await this.enqueueNominatim(async () => {
      const resp = await axios.get('https://nominatim.openstreetmap.org/reverse', {
        params: {
          format: 'json',
          lat: gridLat,
          lon: gridLng,
          zoom: 18,
          addressdetails: 1,
          'accept-language': 'th',
        },
        headers: {
          Accept: 'application/json',
          'User-Agent': NOMINATIM_USER_AGENT,
        },
        timeout: NOMINATIM_TIMEOUT_MS,
      });
      const data = resp?.data || {};
      const addr = data.address || {};
      const road = String(addr.road || addr.pedestrian || addr.highway || '').trim();
      const district = String(
        addr.subdistrict || addr.suburb || addr.municipality || addr.district || addr.city_district || addr.city || '',
      ).trim();
      const displayName = String(data.display_name || '').trim();
      const shortAddress =
        road && district
          ? `${road}, ${district}`
          : district || (displayName ? displayName.split(',')[0].trim() : `${gridLat.toFixed(4)}, ${gridLng.toFixed(4)}`);

      return {
        road,
        district,
        shortAddress,
        displayName,
        lat: gridLat,
        lng: gridLng,
      };
    });

    if (remote) {
      await this.writeCache(cacheKey, remote, GEOCODE_CACHE_TTL_SEC);
      return { ...remote, source: 'NOMINATIM' };
    }

    return {
      road: '',
      district: '',
      shortAddress: `${gridLat.toFixed(4)}, ${gridLng.toFixed(4)}`,
      displayName: '',
      lat: gridLat,
      lng: gridLng,
      source: 'FALLBACK',
    };
  }

  private async findLocalMatches(normQuery: string, limit: number): Promise<GeocodedPlace[]> {
    const out: GeocodedPlace[] = [];

    if (this.stationService) {
      try {
        const stations = await this.stationService.getStations(true);
        for (const st of stations) {
          const hay = `${st.name || ''} ${st.area || ''}`.toLowerCase();
          if (hay.includes(normQuery) && Number.isFinite(Number(st.lat)) && Number.isFinite(Number(st.lng))) {
            out.push({
              name: st.name,
              address: st.area || 'จุดตั้งวิน GOZIPP',
              lat: Number(st.lat),
              lng: Number(st.lng),
              category: '🛵 จุดวิน',
              source: 'STATION',
            });
          }
          if (out.length >= limit) return out;
        }
      } catch {
        // Ignore station lookup error and continue with built-in landmarks
      }
    }

    for (const p of POPULAR_TH_PLACES) {
      const hay = `${p.name} ${p.address}`.toLowerCase();
      if (hay.includes(normQuery)) {
        out.push({ ...p, source: 'POPULAR' });
      }
      if (out.length >= limit) break;
    }

    return out;
  }

  private mergeUniquePlaces(primary: GeocodedPlace[], secondary: GeocodedPlace[], limit: number): GeocodedPlace[] {
    const seen = new Set<string>();
    const out: GeocodedPlace[] = [];
    for (const item of [...primary, ...secondary]) {
      const key = item.name.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= limit) break;
    }
    return out;
  }

  private async enqueueNominatim<T>(fn: () => Promise<T>): Promise<T | null> {
    let result: T | null = null;
    const run = async () => {
      const waitMs = Math.max(0, NOMINATIM_MIN_INTERVAL_MS - (Date.now() - this.lastNominatimAt));
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      this.lastNominatimAt = Date.now();
      try {
        result = await fn();
      } catch (err: any) {
        this.logger.warn(`Nominatim upstream error: ${err?.message || err}`);
        result = null;
      }
    };
    const next = this.nominatimQueue.then(run, run);
    this.nominatimQueue = next;
    await next;
    return result;
  }

  private async readCache<T>(key: string): Promise<T | null> {
    if (!this.redis) return null;
    try {
      const raw = await this.redis.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private async writeCache(key: string, value: unknown, ttlSec: number): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSec);
    } catch {
      // Cache write failures never break geocoding responses
    }
  }

  private haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Radius of the earth in km
    const dLat = this.deg2rad(lat2 - lat1);
    const dLon = this.deg2rad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.deg2rad(lat1)) * Math.cos(this.deg2rad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  private deg2rad(deg: number): number {
    return deg * (Math.PI / 180);
  }
}
