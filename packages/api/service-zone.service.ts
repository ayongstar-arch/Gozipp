import { Injectable, BadRequestException, NotFoundException, Logger, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';

export type GeoRolloutMode = 'ALL_THAILAND' | 'RESTRICTED_ZONES';

export interface ServiceZone {
  id: string;
  name: string;
  province: string;
  description?: string;
  centerLat: number;
  centerLng: number;
  radiusKm: number;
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
  reason?: 'OK' | 'OUT_OF_SERVICE_AREA' | 'SERVICE_DISABLED_IN_ZONE';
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
    centerLat: number;
    centerLng: number;
    radiusKm: number;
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
      ...THAILAND_ZONE_PRESETS[0], // Samut Prakan Pilot Zone pre-enabled
      isActive: true,
      updatedAt: new Date().toISOString(),
    },
    {
      ...THAILAND_ZONE_PRESETS[1], // Bangna-Sukhumvit ready for Phase 2 toggle
      isActive: false,
      updatedAt: new Date().toISOString(),
    },
    {
      ...THAILAND_ZONE_PRESETS[3], // BKK CBD ready for Phase 3 toggle
      isActive: false,
      updatedAt: new Date().toISOString(),
    },
  ];

  private outOfZoneEvents: OutOfZoneDemandEvent[] = [];

  constructor() {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', (err) => {
      this.logger.debug(`Redis non-fatal notice in ServiceZoneService: ${err.message}`);
    });
  }

  async onModuleInit() {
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
    this.logger.log(
      `ServiceZoneService initialized [mode=${this.mode}, zones=${this.zones.length}, active=${this.zones.filter((z) => z.isActive).length}]`,
    );
  }

  private async persistToRedis() {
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
    await this.persistToRedis();
    this.logger.log(`Geo rollout mode changed to: ${mode}`);
    return { mode: this.mode, activeZonesCount: this.zones.filter((z) => z.isActive).length };
  }

  async upsertZone(input: Partial<ServiceZone> & { name: string; centerLat: number; centerLng: number; radiusKm: number }) {
    const name = String(input.name || '').trim();
    if (!name) throw new BadRequestException('กรุณาระบุชื่อโซนพื้นที่');

    const centerLat = Number(input.centerLat);
    const centerLng = Number(input.centerLng);
    const radiusKm = Number(input.radiusKm);

    if (isNaN(centerLat) || centerLat < -90 || centerLat > 90 || isNaN(centerLng) || centerLng < -180 || centerLng > 180) {
      throw new BadRequestException('พิกัด Lat/Lng ของโซนไม่ถูกต้อง');
    }
    if (isNaN(radiusKm) || radiusKm < 0.5 || radiusKm > 150) {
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
      centerLat,
      centerLng,
      radiusKm,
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

    await this.persistToRedis();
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

    await this.persistToRedis();
    return zone;
  }

  async deleteZone(id: string) {
    const before = this.zones.length;
    this.zones = this.zones.filter((z) => z.id !== id);
    if (this.zones.length === before) {
      throw new NotFoundException(`ไม่พบโซนพื้นที่รหัส ${id}`);
    }
    await this.persistToRedis();
    return { success: true, deletedId: id };
  }

  // --- REAL-TIME GEO-FENCE CHECK (PASSENGER & RIDE ENFORCEMENT) ---

  checkAvailability(lat: number, lng: number, serviceType?: string): ServiceAvailabilityResult {
    const normalizedService = (serviceType || 'MOTO').toUpperCase();
    const activeZones = this.zones
      .filter((z) => z.isActive)
      .map((z) => ({
        id: z.id,
        name: z.name,
        province: z.province,
        centerLat: z.centerLat,
        centerLng: z.centerLng,
        radiusKm: z.radiusKm,
        allowMoto: z.allowMoto,
        allowTaxi: z.allowTaxi,
        isPilot: z.isPilot,
      }));

    // Find matching active zone (closest matching center if overlapping)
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
        if (dist <= z.radiusKm && dist < matchedDist) {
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

    // RESTRICTED_ZONES (Geo-Fenced Pilot Launch Mode)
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
    // Cluster by ~2 km grid (0.02 deg) so Admin sees hotspots to expand next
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
