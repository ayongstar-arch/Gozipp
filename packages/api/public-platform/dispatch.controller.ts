import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, RolesGuard } from '../common/guards';
import { Roles } from '../common/decorators';
import { DispatchService } from './dispatch.service';
import {
  CreateServiceRequestDto,
  AssignProviderDto,
  RespondToAssignmentDto,
  UpdateAssignmentProgressDto,
  CancelRequestDto,
} from './dtos';

const NETWORK_ADMIN_ROLES = ['ADMIN', 'OPERATIONS', 'SUPER_ADMIN'];

/**
 * GOZIPP Public — Stage 3a Dispatch (RESIDENCE / HOSPITAL / COMMUNITY only; see dispatch.service.ts).
 * Admin/ops-operated for now — no public-provider-facing authentication exists yet, so every
 * route here is a dispatcher action, including recording a provider's own accept/decline/progress.
 */
@Controller('network/requests')
@UseGuards(AuthGuard, RolesGuard)
export class NetworkDispatchController {
  constructor(private readonly dispatch: DispatchService) {}

  @Post()
  @Roles(...NETWORK_ADMIN_ROLES)
  create(@Body() dto: CreateServiceRequestDto, @Req() req: any) {
    return this.dispatch.createRequest(dto, req.user.sub);
  }

  @Get()
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  list(@Query('domain') domain?: string, @Query('organizationId') organizationId?: string, @Query('status') status?: string) {
    return this.dispatch.list({ domain, organizationId, status });
  }

  @Get(':id')
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  findOne(@Param('id') id: string) {
    return this.dispatch.findOne(id);
  }

  @Get(':id/assignments')
  @Roles(...NETWORK_ADMIN_ROLES, 'AUDITOR', 'SUPPORT')
  listAssignments(@Param('id') id: string) {
    return this.dispatch.listAssignments(id);
  }

  @Post(':id/assign')
  @Roles(...NETWORK_ADMIN_ROLES)
  assign(@Param('id') id: string, @Body() dto: AssignProviderDto, @Req() req: any) {
    return this.dispatch.assign(id, dto.providerId, req.user.sub);
  }

  @Post(':id/unfulfilled')
  @Roles(...NETWORK_ADMIN_ROLES)
  markUnfulfilled(@Param('id') id: string, @Body() dto: CancelRequestDto, @Req() req: any) {
    return this.dispatch.markUnfulfilled(id, dto.reason, req.user.sub);
  }

  @Post(':id/cancel')
  @Roles(...NETWORK_ADMIN_ROLES)
  cancel(@Param('id') id: string, @Body() dto: CancelRequestDto, @Req() req: any) {
    return this.dispatch.cancel(id, dto.reason, req.user.sub);
  }

  @Post('assignments/:assignmentId/respond')
  @Roles(...NETWORK_ADMIN_ROLES)
  respond(@Param('assignmentId') assignmentId: string, @Body() dto: RespondToAssignmentDto, @Req() req: any) {
    return this.dispatch.respond(assignmentId, dto.decision, req.user.sub);
  }

  @Post('assignments/:assignmentId/progress')
  @Roles(...NETWORK_ADMIN_ROLES)
  updateProgress(@Param('assignmentId') assignmentId: string, @Body() dto: UpdateAssignmentProgressDto, @Req() req: any) {
    return this.dispatch.updateProgress(assignmentId, dto.status, req.user.sub);
  }
}
