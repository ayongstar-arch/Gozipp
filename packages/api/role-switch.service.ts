import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { AuthService, DeviceMetadata } from './auth/auth.service';
import { AuditLogService } from './common/audit-log.service';
import { assertConsent, recordConsent } from './common/consent';
import { DriverService } from './driver.service';

type Role = 'PASSENGER' | 'DRIVER';
/** NEW: accept the terms, then the account is made. PIN: prove the other account once. READY: just open it. */
export type SwitchState = 'NEW' | 'PIN' | 'READY';
interface Handoff { from: Role; fromId: string; phone: string }

const CODE_SECONDS = 120;
/** Long enough to type the PIN, and the OTP that a new device may ask for. */
const LINK_SECONDS = 900;
const key = (code: string) => `role-switch:${createHash('sha256').update(code).digest('hex')}`;
const other = (role: Role): Role => (role === 'DRIVER' ? 'PASSENGER' : 'DRIVER');

/**
 * One person, two separate accounts (passenger, driver) with the same phone number.
 * A signed-in account hands over to the other app with a one-time code. The other account opens without
 * its PIN only after both were proven once (drivers.linked_passenger_id) and while the numbers still match:
 * a recycled phone number alone must never open somebody else's account.
 */
@Injectable()
export class RoleSwitchService {
  private redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: true });

  constructor(
    private readonly dataSource: DataSource,
    private readonly auth: AuthService,
    private readonly drivers: DriverService,
    private readonly audit: AuditLogService,
  ) {}

  /** exists: false only for a passenger without a driver account, who has to apply as a driver first. */
  async start(userId: string, role: Role): Promise<{ exists: boolean; code?: string }> {
    const me: any = await this.auth.findUserById(userId, role);
    if (!me?.phone) throw new BadRequestException('บัญชีนี้ยังไม่มีเบอร์โทร กรุณาเข้าสู่ระบบด้วยเบอร์โทรก่อน');
    if (role === 'DRIVER') {
      const rest = await this.drivers.goOffline(userId);
      if (rest.status === 'BUSY') throw new ConflictException('คุณมีงานอยู่ กรุณาส่งผู้โดยสารให้เสร็จก่อน');
    } else {
      if (await this.drivers.hasOpenRideAsPassenger(me.phone)) throw new ConflictException('คุณกำลังเดินทางอยู่ กรุณารอให้จบเที่ยวก่อน');
      if (!(await this.auth.findUserByPhone(me.phone, 'DRIVER'))) return { exists: false };
    }
    const code = randomBytes(32).toString('hex');
    const handoff: Handoff = { from: role, fromId: userId, phone: me.phone };
    await this.redis.set(key(code), JSON.stringify(handoff), 'EX', CODE_SECONDS);
    return { exists: true, code };
  }

  /** What the other app should show. Uses nothing up. */
  async preview(code: string) {
    const handoff = await this.read(code);
    const { state, target, source } = await this.resolve(handoff);
    if (state === 'PIN') await this.redis.expire(key(code), LINK_SECONDS);
    return { state, role: other(handoff.from), phone: handoff.phone, name: (target?.name || source.name || '') as string };
  }

  async complete(code: string, consent: { acceptTerms?: boolean; marketingOptIn?: boolean }, device: DeviceMetadata & { userAgent?: string }) {
    const seen = await this.resolve(await this.read(code));
    if (seen.state === 'PIN') throw new UnauthorizedException('กรุณาใส่ PIN ของบัญชีนี้ก่อน');
    if (seen.state === 'NEW') assertConsent({ acceptTerms: consent.acceptTerms });

    const handoff = await this.take(code);
    const { state, source, target: found } = await this.resolve(handoff);
    let target = found;
    const role = other(handoff.from);
    if (state === 'PIN') throw new UnauthorizedException('กรุณาใส่ PIN ของบัญชีนี้ก่อน');
    if (state === 'NEW') {
      target = await this.auth.createPassenger(handoff.phone, source.name);
      await recordConsent((q, p) => this.dataSource.query(q, p), handoff.phone, {
        acceptTerms: true, marketingOptIn: consent.marketingOptIn, role, ip: device.ipAddress, userAgent: device.userAgent, source: 'ROLE_SWITCH',
      }, true);
    }
    await this.link(handoff, target.id);
    await this.log(handoff, target.id, device);
    const session = await this.auth.openSession(target, role, device);
    return { ...session, role, hasPin: !!target.pin_hash };
  }

  /** After the PIN sign-in: both accounts are proven, so the next switch needs no PIN. */
  async confirmLink(code: string, userId: string, role: Role, device: DeviceMetadata) {
    const handoff = await this.read(code);
    const me: any = await this.auth.findUserById(userId, role);
    if (role !== other(handoff.from) || me?.phone !== handoff.phone) throw new BadRequestException('บัญชีไม่ตรงกัน');
    await this.resolve(handoff); // the first account must still have this number
    await this.take(code);
    await this.link(handoff, userId);
    await this.log(handoff, userId, device);
    return { success: true };
  }

  private async resolve(handoff: Handoff): Promise<{ state: SwitchState; source: any; target: any }> {
    const role = other(handoff.from);
    const source: any = await this.auth.findUserById(handoff.fromId, handoff.from);
    if (source?.phone !== handoff.phone) throw this.expired();
    const target: any = await this.auth.findUserByPhone(handoff.phone, role);
    if (!target) {
      if (role === 'DRIVER') throw this.expired();
      return { state: 'NEW', source, target };
    }
    // Without a PIN the account was never finished, and this number was already proven by the other one.
    if (!target.pin_hash) return { state: 'READY', source, target };
    const [driverId, passengerId] = role === 'DRIVER' ? [target.id, handoff.fromId] : [handoff.fromId, target.id];
    const [linked] = await this.dataSource.query(`SELECT 1 FROM drivers WHERE id = $1 AND linked_passenger_id = $2`, [driverId, passengerId]);
    return { state: linked ? 'READY' : 'PIN', source, target };
  }

  private async link(handoff: Handoff, targetId: string) {
    const [driverId, passengerId] = handoff.from === 'DRIVER' ? [handoff.fromId, targetId] : [targetId, handoff.fromId];
    await this.dataSource.query(`UPDATE drivers SET linked_passenger_id = $2 WHERE id = $1`, [driverId, passengerId]);
  }

  private log(handoff: Handoff, targetId: string, device: DeviceMetadata) {
    return this.audit.log({
      actorId: handoff.fromId, actorRole: handoff.from, action: 'ROLE_SWITCH',
      resourceType: other(handoff.from), resourceId: targetId, ipAddress: device.ipAddress,
    });
  }

  private expired() {
    return new BadRequestException({ message: 'ลิงก์สลับหมดอายุแล้ว กรุณากดสลับใหม่อีกครั้ง', code: 'SWITCH_EXPIRED' });
  }

  private parse(raw: string | null): Handoff {
    if (!raw) throw this.expired();
    return JSON.parse(raw);
  }

  private async read(code: string) {
    return this.parse(await this.redis.get(key(code)));
  }

  /** Read and delete in one step, so a code can never be used twice. */
  private async take(code: string) {
    const res = await this.redis.multi().get(key(code)).del(key(code)).exec();
    return this.parse((res?.[0]?.[1] as string) ?? null);
  }
}
