import { BadRequestException, Controller, Get, Header, Query, StreamableFile } from '@nestjs/common';
import * as QRCode from 'qrcode';

const INVITE_CODE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Invite QR image served from our own domain: the web app's CSP blocks QR websites, and an
 * invite code should not be sent to them. Only ever encodes a link to our own site.
 */
@Controller('public/qr')
export class PublicQrController {
  @Get('invite.png')
  @Header('Cache-Control', 'public, max-age=86400')
  async invite(@Query('ref') ref?: string): Promise<StreamableFile> {
    if (ref !== undefined && (typeof ref !== 'string' || !INVITE_CODE.test(ref))) {
      throw new BadRequestException('Invalid invite code');
    }
    const site = (process.env.NEXT_PUBLIC_BASE_URL || 'https://gozipp.app').replace(/\/+$/, '');
    const png = await QRCode.toBuffer(ref ? `${site}/passenger?ref=${ref}` : site, { width: 600, margin: 2 });
    return new StreamableFile(png, { type: 'image/png' });
  }
}
