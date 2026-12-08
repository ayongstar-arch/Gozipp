import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  NetworkEnabledGuard,
  NetworkJwtFamilyGuard,
  NetworkTokenFamilies,
  TenantGuard,
} from '../public-platform/network-tenant.guards';
import { HospitalActiveStaffGuard } from './hospital-active-staff.guard';
import { HospitalStaffContext, HospitalStaffService } from './hospital-staff.service';
import { HospitalDispatchService } from './hospital-dispatch.service';
import { HospitalLifecycleService } from './hospital-lifecycle.service';
import {
  RespondHospitalOfferDto,
  StaffPresenceDto,
  TransitionHospitalRequestDto,
} from './hospital-wheelchair.dtos';

@Controller(['hospital-wheelchair/staff', 'network/hospital-wheelchair/staff'])
@UseGuards(NetworkEnabledGuard, NetworkJwtFamilyGuard, TenantGuard, HospitalActiveStaffGuard)
@NetworkTokenFamilies('NETWORK_PROVIDER')
export class HospitalStaffController {
  constructor(
    private readonly staffService: HospitalStaffService,
    private readonly dispatch: HospitalDispatchService,
    private readonly lifecycle: HospitalLifecycleService,
  ) {}

  private staffCtx(req: any): HospitalStaffContext {
    return {
      staffId: req.hospitalStaff.id,
      providerId: req.user.id,
      organizationId: req.tenant.organizationId,
      employeeCode: req.hospitalStaff.employee_code,
      status: req.hospitalStaff.status,
    };
  }

  @Get('portal')
  getPortalContext(@Req() req: any) {
    return this.staffService.getStaffPortalContext(this.staffCtx(req));
  }

  @Post('presence')
  updatePresence(@Body() dto: StaffPresenceDto, @Req() req: any) {
    return this.staffService.updatePresence(this.staffCtx(req), dto);
  }

  @Post('offers/:offerId/respond')
  respondOffer(
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() dto: RespondHospitalOfferDto,
    @Req() req: any,
  ) {
    return this.dispatch.respondToOffer(this.staffCtx(req), offerId, dto);
  }

  @Post('requests/:id/transition')
  transitionRequest(
    @Param('id', ParseUUIDPipe) requestId: string,
    @Body() dto: TransitionHospitalRequestDto,
    @Req() req: any,
  ) {
    return this.lifecycle.transitionByStaff(this.staffCtx(req), requestId, dto);
  }
}
