import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { PublicAuditService } from './public-audit.service';

/** GOZIPP Public — read-only audit trail. */
@Controller('network/audit')
@UseGuards(AuthGuard, RolesGuard)
export class NetworkAuditController {
  constructor(private readonly audit: PublicAuditService) {}

  @Get()
  @Roles('SUPER_ADMIN', 'ADMIN', 'SECURITY', 'SAFETY', 'FINANCE', 'AUDITOR')
  list(@Query('entityType') entityType?: string, @Query('entityId') entityId?: string, @Query('limit') limit?: string) {
    const n = limit ? parseInt(limit, 10) : 100;
    if (entityType && entityId) return this.audit.listForEntity(entityType, entityId, n);
    return this.audit.listRecent(n);
  }
}
