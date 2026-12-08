import { Injectable, BadRequestException, NotFoundException, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';

export type GeoRolloutMode = 'ALL_THAILAND' | 'RESTRICTED_ZONES';
export type ZoneShapeType = 'CIRCLE' | 'POLYGON';

export interface ServiceZone {
  id: string;
  name: string;
  province: string;
  description?: string;
  shapeType?: ZoneShapeType;
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  polygonCoords?: Array<[number, number]>; // [lat, lng] vertices
  openTime?: string; // HH:mm e.g. '06:00'
  closeTime?: string; // HH:mm e.g. '23:00'
  isActive: boolean;
  allowMoto: boolean;
  allowTaxi: boolean;
  isPilot: boolean;
  updatedAt: string;
}

export interface OutOfZoneDemandEvent {
  id: string;
  lat: number;
  lng: number;
  serviceType: string;
  address?: string;
  timestamp: string;
}

export interface ServiceAvailabilityResult {
  available: boolean;
  mode: GeoRolloutMode;
  reason?: 'OK' | 'OUT_OF_SERVICE_AREA' | 'SERVICE_DISABLED_IN_ZONE' | 'OUTSIDE_OPERATING_HOURS';
  message: string;
  matchedZone: ServiceZone | null;
  nearestZone?: {
    id: string;
    name: string;
    province: string;
    distanceKm: number;
  } | null;
  activeZones: Array<{
    id: string;
    name: string;
    province: string;
    shapeType?: ZoneShapeType;
    centerLat: number;
    centerLng: number;
    radiusKm: number;
    polygonCoords?: Array<[number, number]>;
    openTime?: string;
    closeTime?: string;
    allowMoto: boolean;
    allowTaxi: boolean;
    isPilot: boolean;
  }>;
}

export const THAILAND_ZONE_PRESETS: Omit<ServiceZone, 'isActive' | 'updatedAt'>[] = [
  {
    id: 'ZONE-SAMUTPRAKAN',
    name: 'โซนจังหวัดสมุทรปราการ (นำร่อง)',
    province: 'สมุทรปราการ',
    description: 'ครอบคลุมปากน้ำ สำโรง แบริ่ง บางพลี แพรกษา บางปู เมกาบางนา และสุวรรณภูมิ',
    shapeType: 'CIRCLE',
    centerLat: 13.5991,
    centerLng: 100.6350,
    radiusKm: 20,
    allowMoto: true,
    allowTaxi: true,
    isPilot: true,
  },
  {
    id: 'ZONE-BANGNA-SUKHUMVIT',
    name: 'กทม. โซนบางนา–สุขุมวิทตอนปลาย',
    province: 'กรุงเทพมหานคร',
    description: 'บางนา อุดมสุข ปุณณวิถี อ่อนนุช ประเวศ และลาซาล',
    shapeType: 'CIRCLE',
    centerLat: 13.6682,
    centerLng: 100.6205,
    radiusKm: 8,
    allowMoto: true,
    allowTaxi: true,
    isPilot: false,
  },
  {
    id: 'ZONE-SUVARNABHUMI',
    name: 'โซนท่าอากาศยานสุวรรณภูมิ–ลาดกระบัง',
    province: 'สมุทรปราการ',
    description: 'สนามบินสุวรรณภูมิ กิ่งแก้ว ลาดกระบัง และบางโฉลง',
    shapeType: 'CIRCLE',
    centerLat: 13.6900,
    centerLng: 100.7501,
    radiusKm: 10,
    allowMoto: true,
    allowTaxi: true,
    isPilot: true,
  },
  {
    id: 'ZONE-BKK-CBD',
    name: 'กทม. ชั้นใน (สยาม–อโศก–สีลม–สาทร)',
    province: 'กรุงเทพมหานคร',
    description: 'เขตธุรกิจหลัก ปทุมวัน วัฒนา คลองเตย บางรัก สาทร',
    shapeType: 'CIRCLE',
    centerLat: 13.7463,
    centerLng: 100.5348,
    radiusKm: 9,
    allowMoto: true,
    allowTaxi: true,
    isPilot: false,
  },
  {
    id: 'ZONE-NONTHABURI',
    name: 'โซนจังหวัดนนทบุรี',
    province: 'นนทบุรี',
    description: 'เมืองนนทบุรี แคราย งามวงศ์วาน ปากเกร็ด และบางใหญ่',
    shapeType: 'CIRCLE',
    centerLat: 13.8621,
    centerLng: 100.5144,
    radiusKm: 14,
    allowMoto: true,
    allowTaxi: true,
    isPilot: false,
  },
  {
    id: 'ZONE-PATHUMTHANI',
    name: 'โซนจังหวัดปทุมธานี (รังสิต–มธ.)',
    province: 'ปทุมธานี',
    description: 'รังสิต ฟิวเจอร์พาร์ค คลองหลวง และ ม.ธรรมศาสตร์',
    shapeType: 'CIRCLE',
    centerLat: 13.9912,
    centerLng: 100.6167,
    radiusKm: 14,
    allowMoto: true,
    allowTaxi: true,
    isPilot: false,
  },
  {
    id: 'ZONE-CHONBURI',
    name: 'โซนจังหวัดชลบุรี (เมือง–บางแสน–ศรีราชา)',
    province: 'ชลบุรี',
    description: 'ตัวเมืองชลบุรี อมตะนคร บางแสน และศรีราชา',
    shapeType: 'CIRCLE',
    centerLat: 13.3611,
    centerLng: 100.9847,
    radiusKm: 18,
    allowMoto: true,
    allowTaxi: true,
    isPilot: false,
  },
  {
    id: 'ZONE-CHIANGMAI',
    name: 'โซนจังหวัดเชียงใหม่ (ตัวเมือง–นิมมาน)',
    province: 'เชียงใหม่',
    description: 'คูเมือง นิมมานเหมินท์ สนามบินเชียงใหม่ และ มช.',
    shapeType: 'CIRCLE',
    centerLat: 18.7883,
    centerLng: 98.9853,
    radiusKm: 12,
    allowMoto: true,
    allowTaxi: true,
    isPilot: false,
  },
  {
    id: 'ZONE-PHUKET',
    name: 'โซนจังหวัดภูเก็ต',
    province: 'ภูเก็ต',
    description: 'ตัวเมืองภูเก็ต ป่าตอง กะตะ กะรน และสนามบินภูเก็ต',
    shapeType: 'CIRCLE',
    centerLat: 7.8804,
    centerLng: 98.3923,
    radiusKm: 20,
    allowMoto: true,
    allowTaxi: true,
    isPilot: false,
  },
];

@Injectable()
export class ServiceZoneService implements OnModuleInit {
  private readonly logger = new Logger(ServiceZoneService.name);
  private redis: Redis;

  private mode: GeoRolloutMode =
    process.env.GEO_ROLLOUT_MODE === 'RESTRICTED_ZONES' ? 'RESTRICTED_ZONES' : 'ALL_THAILAND';

  private zones: ServiceZone[] = [
    {
      ...THAILAND_ZONE_PRESETS[0],
      isActive: true,
      updatedAt: new Date().toISOString(),
    },
    {
      ...THAILAND_ZONE_PRESETS[1],
      isActive: false,
      updatedAt: new Date().toISOString(),
    },
    {
      ...THAILAND_ZONE_PRESETS[3],
      isActive: false,
      updatedAt: new Date().toISOString(),
    },
  ];

  private outOfZoneEvents: OutOfZoneDemandEvent[] = [];

  constructor(@Optional() private readonly dataSource?: DataSource) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', (err) => {
      this.logger.debug(`Redis non-fatal notice in ServiceZoneService: ${err.message}`);
    });
    // lazyConnect + enableOfflineQueue:false rejects the first command while connecting
    // (ioredis sendCommand), so connect eagerly in production; error listener is attached above.
    if (process.env.NODE_ENV === 'production') this.redis.connect().catch(() => {});
  }

  async onModuleInit() {
    let loadedFromDb = false;
    if (this.dataSource) {
      try {
        const modeRows = await this.dataSource.query(
          `SELECT value FROM system_configs WHERE key = 'geo_rollout_mode' LIMIT 1`,
        );
        if (modeRows?.length && modeRows[0]?.value?.mode) {
          const m = modeRows[0].value.mode;
          if (m === 'RESTRICTED_ZONES' || m === 'ALL_THAILAND') this.mode = m;
        }
        const rows = await this.dataSource.query(`SELECT * FROM service_zones ORDER BY updated_at DESC`);
        if (Array.isArray(rows) && rows.length > 0) {
          this.zones = rows.map((r: any) => ({
            id: r.id,
            name: r.name,
            province: r.province,
            description: r.description || '',
            shapeType: r.shape_type === 'POLYGON' ? 'POLYGON' : 'CIRCLE',
            centerLat: Number(r.center_lat),
            centerLng: Number(r.center_lng),
            radiusKm: Number(r.radius_km) || 15,
            polygonCoords: Array.isArray(r.polygon_coords) ? r.polygon_coords : undefined,
            openTime: r.open_time || undefined,
            closeTime: r.close_time || undefined,
            isActive: Boolean(r.is_active),
            allowMoto: Boolean(r.allow_moto),
            allowTaxi: Boolean(r.allow_taxi),
            isPilot: Boolean(r.is_pilot),
            updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
          }));
          loadedFromDb = true;
        }
      } catch {}
    }

    if (!loadedFromDb) {
      try {
        const savedMode = await this.redis.get('config:geo_rollout_mode');
        if (savedMode === 'RESTRICTED_ZONES' || savedMode === 'ALL_THAILAND') {
          this.mode = savedMode;
        }
        const savedZones = await this.redis.get('config:service_zones');
        if (savedZones) {
          const parsed = JSON.parse(savedZones);
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.zones = parsed;
          }
        }
      } catch {}
    }

    try {
      const savedDemand = await this.redis.lrange('geo:out_of_zone_demand', 0, 299);
      if (Array.isArray(savedDemand) && savedDemand.length > 0) {
        this.outOfZoneEvents = savedDemand
          .map((item) => {
            try {
              return JSON.parse(item);
            } catch {
              return null;
            }
          })
          .filter(Boolean);
      }
    } catch {}

    this.logger.log(
      `ServiceZoneService initialized [mode=${this.mode}, zones=${this.zones.length}, active=${this.zones.filter((z) => z.isActive).length}]`,
    );
  }

  private async persistStorage(updatedZone?: ServiceZone, deletedZoneId?: string) {
    if (this.dataSource) {
      try {
        await this.dataSource.query(
          `INSERT INTO system_configs (key, value, updated_by, updated_at)
           VALUES ('geo_rollout_mode', $1::jsonb, 'ADMIN', NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify({ mode: this.mode })],
        );
        if (updatedZone) {
          await this.dataSource.query(
            `INSERT INTO service_zones (
               id, name, province, description, shape_type, center_lat, center_lng, radius_km,
               polygon_coords, open_time, close_time, is_active, allow_moto, allow_taxi, is_pilot, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,NOW())
             ON CONFLICT (id) DO UPDATE SET
               name = EXCLUDED.name, province = EXCLUDED.province, description = EXCLUDED.description,
               shape_type = EXCLUDED.shape_type, center_lat = EXCLUDED.center_lat, center_lng = EXCLUDED.center_lng,
               radius_km = EXCLUDED.radius_km, polygon_coords = EXCLUDED.polygon_coords,
               open_time = EXCLUDED.open_time, close_time = EXCLUDED.close_time,
               is_active = EXCLUDED.is_active, allow_moto = EXCLUDED.allow_moto,
               allow_taxi = EXCLUDED.allow_taxi, is_pilot = EXCLUDED.is_pilot, updated_at = NOW()`,
            [
              updatedZone.id,
              updatedZone.name,
              updatedZone.province,
              updatedZone.description || '',
              updatedZone.shapeType || 'CIRCLE',
              updatedZone.centerLat,
              updatedZone.centerLng,
              updatedZone.radiusKm,
              updatedZone.polygonCoords ? JSON.stringify(updatedZone.polygonCoords) : null,
              updatedZone.openTime || null,
              updatedZone.closeTime || null,
              updatedZone.isActive,
              updatedZone.allowMoto,
              updatedZone.allowTaxi,
              updatedZone.isPilot,
            ],
          );
        }
        if (deletedZoneId) {
          await this.dataSource.query(`DELETE FROM service_zones WHERE id = $1`, [deletedZoneId]);
        }
      } catch {}
    }

    try {
      await this.redis.set('config:geo_rollout_mode', this.mode);
      await this.redis.set('config:service_zones', JSON.stringify(this.zones));
    } catch {}
  }

  // --- ADMIN CONFIGURATION ---

  getConfig() {
    return {
      mode: this.mode,
      zones: this.zones,
      presets: THAILAND_ZONE_PRESETS,
      outOfZoneSummary: this.getOutOfZoneDemand(),
    };
  }

  async setRolloutMode(mode: GeoRolloutMode) {
    if (mode !== 'ALL_THAILAND' && mode !== 'RESTRICTED_ZONES') {
      throw new BadRequestException('โหมดการเปิดพื้นที่ไม่ถูกต้อง (ต้องเป็น ALL_THAILAND หรือ RESTRICTED_ZONES)');
    }
    this.mode = mode;
    await this.persistStorage();
    this.logger.log(`Geo rollout mode changed to: ${mode}`);
    return { mode: this.mode, activeZonesCount: this.zones.filter((z) => z.isActive).length };
  }

  async upsertZone(
    input: Partial<ServiceZone> & { name: string; centerLat?: number; centerLng?: number; radiusKm?: number },
  ) {
    const name = String(input.name || '').trim();
    if (!name) throw new BadRequestException('กรุณาระบุชื่อโซนพื้นที่');

    const shapeType: ZoneShapeType = input.shapeType === 'POLYGON' ? 'POLYGON' : 'CIRCLE';
    let polygonCoords: Array<[number, number]> | undefined;

    let centerLat = Number(input.centerLat);
    let centerLng = Number(input.centerLng);
    const radiusKm = Number(input.radiusKm ?? 15);

    if (shapeType === 'POLYGON') {
      if (!Array.isArray(input.polygonCoords) || input.polygonCoords.length < 3) {
        throw new BadRequestException('โซนแบบหลายเหลี่ยม (Polygon) ต้องมีจุดพิกัดอย่างน้อย 3 จุดขึ้นไป');
      }
      polygonCoords = input.polygonCoords.map((pt) => {
        const pLat = Number(pt[0]);
        const pLng = Number(pt[1]);
        if (isNaN(pLat) || pLat < -90 || pLat > 90 || isNaN(pLng) || pLng < -180 || pLng > 180) {
          throw new BadRequestException('พิกัดจุดมุมของ Polygon ไม่ถูกต้อง');
        }
        return [Number(pLat.toFixed(6)), Number(pLng.toFixed(6))];
      });
      // Compute centroid if centerLat/Lng missing
      if (isNaN(centerLat) || isNaN(centerLng)) {
        centerLat = polygonCoords.reduce((s, p) => s + p[0], 0) / polygonCoords.length;
        centerLng = polygonCoords.reduce((s, p) => s + p[1], 0) / polygonCoords.length;
      }
    }

    if (isNaN(centerLat) || centerLat < -90 || centerLat > 90 || isNaN(centerLng) || centerLng < -180 || centerLng > 180) {
      throw new BadRequestException('พิกัด Lat/Lng ของโซนไม่ถูกต้อง');
    }
    if (shapeType === 'CIRCLE' && (isNaN(radiusKm) || radiusKm < 0.5 || radiusKm > 150)) {
      throw new BadRequestException('รัศมีโซนต้องอยู่ระหว่าง 0.5 ถึง 150 กม.');
    }

    const id =
      (input.id && String(input.id).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')) ||
      `ZONE-${Date.now()}`;

    const existingIdx = this.zones.findIndex((z) => z.id === id);
    const zone: ServiceZone = {
      id,
      name,
      province: String(input.province || 'สมุทรปราการ').trim(),
      description: input.description ? String(input.description).trim() : '',
      shapeType,
      centerLat: Number(centerLat.toFixed(6)),
      centerLng: Number(centerLng.toFixed(6)),
      radiusKm: isNaN(radiusKm) ? 15 : radiusKm,
      polygonCoords,
      openTime: input.openTime ? String(input.openTime).trim() : undefined,
      closeTime: input.closeTime ? String(input.closeTime).trim() : undefined,
      isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
      allowMoto: input.allowMoto !== undefined ? Boolean(input.allowMoto) : true,
      allowTaxi: input.allowTaxi !== undefined ? Boolean(input.allowTaxi) : true,
      isPilot: input.isPilot !== undefined ? Boolean(input.isPilot) : true,
      updatedAt: new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      this.zones[existingIdx] = zone;
    } else {
      this.zones.unshift(zone);
    }

    await this.persistStorage(zone);
    return zone;
  }

  async toggleZone(
    id: string,
    patch: Partial<Pick<ServiceZone, 'isActive' | 'allowMoto' | 'allowTaxi' | 'isPilot'>>,
  ) {
    const zone = this.zones.find((z) => z.id === id);
    if (!zone) throw new NotFoundException(`ไม่พบโซนพื้นที่รหัส ${id}`);

    if (typeof patch.isActive === 'boolean') zone.isActive = patch.isActive;
    if (typeof patch.allowMoto === 'boolean') zone.allowMoto = patch.allowMoto;
    if (typeof patch.allowTaxi === 'boolean') zone.allowTaxi = patch.allowTaxi;
    if (typeof patch.isPilot === 'boolean') zone.isPilot = patch.isPilot;
    zone.updatedAt = new Date().toISOString();

    await this.persistStorage(zone);
    return zone;
  }

  async deleteZone(id: string) {
    const before = this.zones.length;
    this.zones = this.zones.filter((z) => z.id !== id);
    if (this.zones.length === before) {
      throw new NotFoundException(`ไม่พบโซนพื้นที่รหัส ${id}`);
    }
    await this.persistStorage(undefined, id);
    return { success: true, deletedId: id };
  }

  // --- REAL-TIME GEO-FENCE CHECK (CIRCLE + POLYGON + TIME WINDOW) ---

  checkAvailability(lat: number, lng: number, serviceType?: string, nowDate?: Date): ServiceAvailabilityResult {
    const normalizedService = (serviceType || 'MOTO').toUpperCase();
    const activeZones = this.zones
      .filter((z) => z.isActive)
      .map((z) => ({
        id: z.id,
        name: z.name,
        province: z.province,
        shapeType: z.shapeType || 'CIRCLE',
        centerLat: z.centerLat,
        centerLng: z.centerLng,
        radiusKm: z.radiusKm,
        polygonCoords: z.polygonCoords,
        openTime: z.openTime,
        closeTime: z.closeTime,
        allowMoto: z.allowMoto,
        allowTaxi: z.allowTaxi,
        isPilot: z.isPilot,
      }));

    let matchedZone: ServiceZone | null = null;
    let matchedDist = Infinity;
    let nearestZone: { id: string; name: string; province: string; distanceKm: number } | null = null;

    if (!isNaN(lat) && !isNaN(lng)) {
      for (const z of this.zones.filter((item) => item.isActive)) {
        const dist = this.haversineKm(lat, lng, z.centerLat, z.centerLng);
        if (!nearestZone || dist < nearestZone.distanceKm) {
          nearestZone = {
            id: z.id,
            name: z.name,
            province: z.province,
            distanceKm: Number(dist.toFixed(1)),
          };
        }

        const isInside =
          z.shapeType === 'POLYGON' && Array.isArray(z.polygonCoords) && z.polygonCoords.length >= 3
            ? this.isPointInPolygon(lat, lng, z.polygonCoords)
            : dist <= z.radiusKm;

        if (isInside && dist < matchedDist) {
          matchedZone = z;
          matchedDist = dist;
        }
      }
    }

    if (this.mode === 'ALL_THAILAND') {
      return {
        available: true,
        mode: 'ALL_THAILAND',
        reason: 'OK',
        message: 'เปิดให้บริการทั่วประเทศไทย',
        matchedZone,
        nearestZone,
        activeZones,
      };
    }

    if (!matchedZone) {
      const zoneNames = activeZones.map((z) => z.name).join(', ') || 'พื้นที่นำร่อง';
      return {
        available: false,
        mode: 'RESTRICTED_ZONES',
        reason: 'OUT_OF_SERVICE_AREA',
        message: `ขณะนี้ GOZIPP เปิดให้บริการนำร่องเฉพาะใน${zoneNames} — เรากำลังขยายไปยังพื้นที่ของคุณเร็วๆ นี้`,
        matchedZone: null,
        nearestZone,
        activeZones,
      };
    }

    if (matchedZone.openTime && matchedZone.closeTime) {
      const withinHours = this.isWithinOperatingHours(matchedZone.openTime, matchedZone.closeTime, nowDate);
      if (!withinHours) {
        return {
          available: false,
          mode: 'RESTRICTED_ZONES',
          reason: 'OUTSIDE_OPERATING_HOURS',
          message: `โซน ${matchedZone.name} เปิดให้บริการเฉพาะเวลา ${matchedZone.openTime}–${matchedZone.closeTime} น.`,
          matchedZone,
          nearestZone,
          activeZones,
        };
      }
    }

    if (normalizedService === 'MOTO' && !matchedZone.allowMoto) {
      return {
        available: false,
        mode: 'RESTRICTED_ZONES',
        reason: 'SERVICE_DISABLED_IN_ZONE',
        message: `พื้นที่ ${matchedZone.name} ยังไม่เปิดให้บริการวินมอเตอร์ไซค์ในขณะนี้`,
        matchedZone,
        nearestZone,
        activeZones,
      };
    }

    if (normalizedService === 'TAXI' && !matchedZone.allowTaxi) {
      return {
        available: false,
        mode: 'RESTRICTED_ZONES',
        reason: 'SERVICE_DISABLED_IN_ZONE',
        message: `พื้นที่ ${matchedZone.name} ยังไม่เปิดให้บริการ GOZIPP TAXI ในขณะนี้`,
        matchedZone,
        nearestZone,
        activeZones,
      };
    }

    return {
      available: true,
      mode: 'RESTRICTED_ZONES',
      reason: 'OK',
      message: `อยู่ในพื้นที่ให้บริการ: ${matchedZone.name}`,
      matchedZone,
      nearestZone,
      activeZones,
    };
  }

  public isPointInPolygon(lat: number, lng: number, polygon: Array<[number, number]>): boolean {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const yi = polygon[i][0];
      const xi = polygon[i][1];
      const yj = polygon[j][0];
      const xj = polygon[j][1];

      const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  private isWithinOperatingHours(openTime: string, closeTime: string, refDate?: Date): boolean {
    const [oh, om] = openTime.split(':').map((n) => parseInt(n, 10));
    const [ch, cm] = closeTime.split(':').map((n) => parseInt(n, 10));
    if (isNaN(oh) || isNaN(ch)) return true;

    const now = refDate || new Date();
    // Convert to Thailand time (UTC+7) reliably
    const thaiMs = now.getTime() + (7 * 60 + now.getTimezoneOffset()) * 60000;
    const thaiDate = new Date(thaiMs);
    const curMins = thaiDate.getHours() * 60 + thaiDate.getMinutes();
    const openMins = oh * 60 + (om || 0);
    const closeMins = ch * 60 + (cm || 0);

    if (openMins <= closeMins) {
      return curMins >= openMins && curMins <= closeMins;
    }
    // Overnight window e.g. 22:00 - 04:00
    return curMins >= openMins || curMins <= closeMins;
  }

  // --- OUT-OF-ZONE DEMAND TRACKING (EXPANSION INSIGHTS) ---

  async recordOutOfZoneDemand(lat: number, lng: number, serviceType: string, address?: string) {
    if (isNaN(lat) || isNaN(lng)) return;
    const evt: OutOfZoneDemandEvent = {
      id: `OOZ-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5)),
      serviceType: (serviceType || 'MOTO').toUpperCase(),
      address: address || '',
      timestamp: new Date().toISOString(),
    };
    this.outOfZoneEvents.unshift(evt);
    if (this.outOfZoneEvents.length > 500) this.outOfZoneEvents.pop();
    try {
      await this.redis.lpush('geo:out_of_zone_demand', JSON.stringify(evt));
      await this.redis.ltrim('geo:out_of_zone_demand', 0, 499);
    } catch {}
  }

  getOutOfZoneDemand() {
    const clusters = new Map<
      string,
      { key: string; lat: number; lng: number; count: number; sampleAddress: string; lastSeen: string; services: Record<string, number> }
    >();

    for (const evt of this.outOfZoneEvents) {
      const gLat = Math.round(evt.lat / 0.02) * 0.02;
      const gLng = Math.round(evt.lng / 0.02) * 0.02;
      const key = `${gLat.toFixed(2)},${gLng.toFixed(2)}`;
      const cur = clusters.get(key);
      if (!cur) {
        clusters.set(key, {
          key,
          lat: Number(gLat.toFixed(4)),
          lng: Number(gLng.toFixed(4)),
          count: 1,
          sampleAddress: evt.address || `${evt.lat.toFixed(4)}, ${evt.lng.toFixed(4)}`,
          lastSeen: evt.timestamp,
          services: { [evt.serviceType]: 1 },
        });
      } else {
        cur.count++;
        cur.services[evt.serviceType] = (cur.services[evt.serviceType] || 0) + 1;
        if (!cur.sampleAddress && evt.address) cur.sampleAddress = evt.address;
      }
    }

    const hotspots = Array.from(clusters.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 20);

    return {
      totalAttempts: this.outOfZoneEvents.length,
      hotspots,
      recent: this.outOfZoneEvents.slice(0, 30),
    };
  }

  private haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }
}
