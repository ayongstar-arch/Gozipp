import { Injectable, BadRequestException, NotFoundException, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import Redis from 'ioredis';
import { CreateInviteCodeDto } from './dtos';

export interface WinStationRecord {
  id: string;
  name: string;
  area: string;
  province: string;
  lat: number;
  lng: number;
  radius_m: number;
  isActive: boolean;
  updatedAt: string;
}

export interface InviteCodeRecord {
  code: string;
  winId: string;
  type: 'STATION' | 'REFERRAL' | string;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  note?: string;
  createdBy: string;
  isActive: boolean;
}

export const DEFAULT_WIN_STATIONS: WinStationRecord[] = [
  {
    id: 'WIN-CENTRAL-01',
    name: 'วินเซ็นทรัลพลาซา (Central Plaza)',
    area: 'ปทุมวัน',
    province: 'กรุงเทพมหานคร',
    lat: 13.7463,
    lng: 100.5348,
    radius_m: 120,
    isActive: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'WIN-SAMUTPRAKAN-01',
    name: 'วินตลาดปากน้ำ สมุทรปราการ (นำร่อง)',
    area: 'เมืองสมุทรปราการ',
    province: 'สมุทรปราการ',
    lat: 13.5991,
    lng: 100.5968,
    radius_m: 150,
    isActive: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'WIN-MRT-SUTHISAN',
    name: 'วิน MRT สุทธิสาร ประตู 2',
    area: 'ห้วยขวาง',
    province: 'กรุงเทพมหานคร',
    lat: 13.7898,
    lng: 100.5744,
    radius_m: 100,
    isActive: true,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'WIN-BTS-ARI',
    name: 'วิน BTS อารีย์ ฝั่งลาวิลล่า',
    area: 'พญาไท',
    province: 'กรุงเทพมหานคร',
    lat: 13.7797,
    lng: 100.5448,
    radius_m: 100,
    isActive: true,
    updatedAt: new Date().toISOString(),
  },
];

@Injectable()
export class StationService implements OnModuleInit {
  private readonly logger = new Logger(StationService.name);
  private readonly redis: Redis;
  private stationsCache: WinStationRecord[] = [...DEFAULT_WIN_STATIONS];
  private inviteCodesCache = new Map<string, InviteCodeRecord>([
    [
      'WIN888',
      {
        code: 'WIN888',
        winId: 'WIN-CENTRAL-01',
        type: 'STATION',
        maxUses: 500,
        usedCount: 0,
        expiresAt: '2029-12-31T23:59:59Z',
        note: 'รหัสเชิญวินมาตรฐาน',
        createdBy: 'SYSTEM',
        isActive: true,
      },
    ],
  ]);

  constructor(@Optional() private readonly dataSource?: DataSource) {
    this.redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', () => {});
    // lazyConnect + enableOfflineQueue:false rejects the first command while connecting
    // (ioredis sendCommand), so connect eagerly in production; error listener is attached above.
    if (process.env.NODE_ENV === 'production') this.redis.connect().catch(() => {});
  }

  async onModuleInit() {
    await this.reloadFromStorage();
  }

  async reloadFromStorage(): Promise<WinStationRecord[]> {
    // 1. Authoritative PostgreSQL `stations` table
    if (this.dataSource) {
      try {
        const rows = await this.dataSource.query(
          `SELECT id, name, COALESCE(area, district, 'กรุงเทพมหานคร') AS area,
                  COALESCE(province, 'กรุงเทพมหานคร') AS province,
                  COALESCE(lat, 13.7463) AS lat, COALESCE(lng, 100.5348) AS lng,
                  COALESCE(radius_m, 100) AS radius_m, COALESCE(is_active, TRUE) AS is_active,
                  updated_at
           FROM stations
           ORDER BY created_at ASC`,
        );
        if (Array.isArray(rows) && rows.length > 0) {
          this.stationsCache = rows.map((r: any) => ({
            id: r.id,
            name: r.name,
            area: r.area,
            province: r.province,
            lat: Number(r.lat),
            lng: Number(r.lng),
            radius_m: Number(r.radius_m) || 100,
            isActive: Boolean(r.is_active),
            updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
          }));
          try {
            await this.redis.set('config:win_stations', JSON.stringify(this.stationsCache));
          } catch {}
        }

        const inviteRows = await this.dataSource.query(
          `SELECT code, station_id, type, max_uses, used_count, expires_at, note, created_by, is_active
           FROM invite_codes
           ORDER BY created_at DESC`,
        );
        if (Array.isArray(inviteRows) && inviteRows.length > 0) {
          this.inviteCodesCache.clear();
          for (const ir of inviteRows) {
            this.inviteCodesCache.set(ir.code, {
              code: ir.code,
              winId: ir.station_id || 'WIN-CENTRAL-01',
              type: ir.type || 'STATION',
              maxUses: Number(ir.max_uses) || 100,
              usedCount: Number(ir.used_count) || 0,
              expiresAt: ir.expires_at ? new Date(ir.expires_at).toISOString() : '2029-12-31T23:59:59Z',
              note: ir.note || '',
              createdBy: ir.created_by || 'ADMIN',
              isActive: Boolean(ir.is_active),
            });
          }
        }
        return this.stationsCache;
      } catch (err: any) {
        this.logger.debug(`StationService DB load fallback to Redis/memory: ${err?.message}`);
      }
    }

    // 2. Fallback to Redis `config:win_stations`
    try {
      const raw = await this.redis.get('config:win_stations');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          this.stationsCache = parsed.map((s: any) => ({
            id: String(s.id),
            name: String(s.name),
            area: String(s.area || 'กรุงเทพมหานคร'),
            province: String(s.province || 'กรุงเทพมหานคร'),
            lat: Number(s.lat),
            lng: Number(s.lng),
            radius_m: Number(s.radius_m || s.radius || 100),
            isActive: s.isActive !== undefined ? Boolean(s.isActive) : true,
            updatedAt: s.updatedAt || new Date().toISOString(),
          }));
        }
      }
    } catch {}

    return this.stationsCache;
  }

  getStationsSync(onlyActive = false): WinStationRecord[] {
    return onlyActive ? this.stationsCache.filter((s) => s.isActive) : [...this.stationsCache];
  }

  async getStations(onlyActive = false): Promise<WinStationRecord[]> {
    return this.getStationsSync(onlyActive);
  }

  getStationById(id: string): WinStationRecord | undefined {
    return this.stationsCache.find((s) => s.id === id);
  }

  async saveStation(dto: {
    id: string;
    name: string;
    area?: string;
    province?: string;
    lat: number;
    lng: number;
    radius_m: number;
    isActive?: boolean;
  }): Promise<WinStationRecord> {
    const id = String(dto.id || '').trim().toUpperCase();
    const name = String(dto.name || '').trim();
    if (!id || !name) {
      throw new BadRequestException('กรุณาระบุรหัสวินและชื่อจุดตั้งวิน');
    }

    const lat = Number(dto.lat);
    const lng = Number(dto.lng);
    const radius_m = Math.max(20, Math.min(5000, Number(dto.radius_m) || 100));
    if (isNaN(lat) || lat < -90 || lat > 90 || isNaN(lng) || lng < -180 || lng > 180) {
      throw new BadRequestException('พิกัดจุดตั้งวินไม่ถูกต้อง');
    }

    const record: WinStationRecord = {
      id,
      name,
      area: String(dto.area || 'กรุงเทพมหานคร').trim(),
      province: String(dto.province || dto.area || 'กรุงเทพมหานคร').trim(),
      lat,
      lng,
      radius_m,
      isActive: dto.isActive !== undefined ? Boolean(dto.isActive) : true,
      updatedAt: new Date().toISOString(),
    };

    const idx = this.stationsCache.findIndex((s) => s.id === id);
    if (idx >= 0) {
      this.stationsCache[idx] = record;
    } else {
      this.stationsCache.push(record);
    }

    if (this.dataSource) {
      try {
        await this.dataSource.query(
          `INSERT INTO stations (id, name, district, area, province, lat, lng, radius_m, is_active, updated_at)
           VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, NOW())
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             district = EXCLUDED.district,
             area = EXCLUDED.area,
             province = EXCLUDED.province,
             lat = EXCLUDED.lat,
             lng = EXCLUDED.lng,
             radius_m = EXCLUDED.radius_m,
             is_active = EXCLUDED.is_active,
             updated_at = NOW()`,
          [record.id, record.name, record.area, record.province, record.lat, record.lng, record.radius_m, record.isActive],
        );
      } catch (err: any) {
        this.logger.warn(`Failed persisting station ${record.id} to DB: ${err?.message}`);
      }
    }

    try {
      await this.redis.set('config:win_stations', JSON.stringify(this.stationsCache));
    } catch {}

    return record;
  }

  async deleteStation(id: string) {
    const before = this.stationsCache.length;
    this.stationsCache = this.stationsCache.filter((s) => s.id !== id);
    if (this.stationsCache.length === before) {
      throw new NotFoundException(`ไม่พบจุดตั้งวินรหัส ${id}`);
    }

    if (this.dataSource) {
      try {
        await this.dataSource.query(`DELETE FROM stations WHERE id = $1`, [id]);
      } catch {}
    }

    try {
      await this.redis.set('config:win_stations', JSON.stringify(this.stationsCache));
    } catch {}

    return { success: true, deletedId: id };
  }

  findNearestStationWithinGeofence(lat: number, lng: number): WinStationRecord | null {
    let best: WinStationRecord | null = null;
    let bestDist = Infinity;
    for (const st of this.stationsCache) {
      if (!st.isActive) continue;
      const d = this.calculateDistanceMeters(lat, lng, st.lat, st.lng);
      if (d <= st.radius_m && d < bestDist) {
        best = st;
        bestDist = d;
      }
    }
    return best;
  }

  rankStationsByDistance(lat: number, lng: number): string[] {
    return this.stationsCache
      .filter((s) => s.isActive)
      .map((s) => ({
        id: s.id,
        distance: this.calculateDistanceMeters(lat, lng, s.lat, s.lng),
      }))
      .sort((a, b) => a.distance - b.distance)
      .map((item) => item.id);
  }

  // --- Invite Codes (PostgreSQL + Cache) ---

  async createInviteCode(dto: CreateInviteCodeDto, createdBy = 'ADMIN'): Promise<InviteCodeRecord> {
    const code = String(dto.code || '').trim().toUpperCase();
    if (!code) throw new BadRequestException('กรุณาระบุรหัสเชิญ');
    if (this.inviteCodesCache.has(code)) {
      throw new BadRequestException('รหัสเชิญนี้มีอยู่ในระบบแล้ว');
    }

    const record: InviteCodeRecord = {
      code,
      winId: dto.winId || 'WIN-CENTRAL-01',
      type: dto.type || 'STATION',
      maxUses: Number(dto.maxUses) || 100,
      usedCount: 0,
      expiresAt: dto.expiresAt || '2029-12-31T23:59:59Z',
      note: dto.note || '',
      createdBy,
      isActive: true,
    };

    this.inviteCodesCache.set(code, record);

    if (this.dataSource) {
      try {
        await this.dataSource.query(
          `INSERT INTO invite_codes (code, station_id, type, max_uses, used_count, expires_at, note, created_by, is_active)
           VALUES ($1, $2, $3, $4, 0, $5, $6, $7, TRUE)
           ON CONFLICT (code) DO NOTHING`,
          [record.code, record.winId, record.type, record.maxUses, record.expiresAt, record.note, record.createdBy],
        );
      } catch (err: any) {
        this.logger.warn(`Failed persisting invite code ${code}: ${err?.message}`);
      }
    }

    return record;
  }

  getAllInviteCodes(): InviteCodeRecord[] {
    return Array.from(this.inviteCodesCache.values());
  }

  getInviteCode(code: string): InviteCodeRecord | undefined {
    return this.inviteCodesCache.get(String(code || '').trim().toUpperCase());
  }

  async incrementInviteUsage(code: string) {
    const normalized = String(code || '').trim().toUpperCase();
    const item = this.inviteCodesCache.get(normalized);
    if (item) {
      item.usedCount += 1;
    }
    if (this.dataSource) {
      try {
        await this.dataSource.query(`UPDATE invite_codes SET used_count = used_count + 1 WHERE code = $1`, [normalized]);
      } catch {}
    }
  }

  calculateDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371e3;
    const p1 = (lat1 * Math.PI) / 180;
    const p2 = (lat2 * Math.PI) / 180;
    const dp = ((lat2 - lat1) * Math.PI) / 180;
    const dl = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dp / 2) * Math.sin(dp / 2) +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}
