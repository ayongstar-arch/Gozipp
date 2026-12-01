import { BadRequestException, Controller, Get, Query, UseGuards } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthGuard, RolesGuard } from './guards';
import { Roles } from './decorators';
import { ensureConsentTable } from './consent';
import { normalizeThaiMobileNumber } from './phone.util';

/** PDPA: lets authorised staff export the consent history of one phone number. */
@Controller('admin/consents')
@UseGuards(AuthGuard, RolesGuard)
export class ConsentAdminController {
  constructor(private readonly dataSource: DataSource) {}

  @Get()
  @Roles('SUPER_ADMIN', 'ADMIN', 'AUDITOR', 'SUPPORT')
  async history(@Query('phone') phone: string) {
    const normalized = normalizeThaiMobileNumber(phone || '');
    if (!normalized) throw new BadRequestException('phone is required');
    const q = (sql: string, params?: any[]) => this.dataSource.query(sql, params);
    await ensureConsentTable(q);
    const rows = await q(
      `SELECT consent_type, document_version, granted, user_type, source, ip_address, created_at, verified_at
         FROM user_consents WHERE phone = $1 ORDER BY created_at DESC LIMIT 200`,
      [normalized],
    );
    return { phone: normalized, consents: rows };
  }
}
