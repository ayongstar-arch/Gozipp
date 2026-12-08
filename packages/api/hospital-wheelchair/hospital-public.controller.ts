import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { NetworkEnabledGuard } from '../public-platform/network-tenant.guards';
import { HospitalTopologyService } from './hospital-topology.service';
import { HospitalDispatchService } from './hospital-dispatch.service';
import {
  CancelPublicWheelchairRequestDto,
  CreatePublicWheelchairRequestDto,
} from './hospital-wheelchair.dtos';

@Controller(['hospital-wheelchair/public', 'network/hospital-wheelchair/public'])
@UseGuards(NetworkEnabledGuard)
export class HospitalPublicController {
  constructor(
    private readonly topology: HospitalTopologyService,
    private readonly dispatch: HospitalDispatchService,
  ) {}

  @Get('resolve-qr/:qrToken')
  resolveQr(@Param('qrToken') qrToken: string) {
    return this.topology.resolveQrToken(qrToken);
  }

  @Post('requests')
  createRequest(@Body() dto: CreatePublicWheelchairRequestDto) {
    return this.dispatch.createPublicRequest(dto);
  }

  @Get('requests/:trackingToken')
  trackRequest(@Param('trackingToken') trackingToken: string) {
    return this.dispatch.getPublicTracking(trackingToken);
  }

  @Post('requests/:trackingToken/cancel')
  cancelRequest(
    @Param('trackingToken') trackingToken: string,
    @Body() dto: CancelPublicWheelchairRequestDto,
  ) {
    return this.dispatch.cancelPublicRequest(trackingToken, dto.reason);
  }
}
