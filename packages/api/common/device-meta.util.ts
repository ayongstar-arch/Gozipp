import type { DeviceMetadata } from '../auth/auth.service';

/** Device details of the caller, from its headers. Safe to call without a request. */
export function deviceMetaFrom(req: any): DeviceMetadata {
  const headers = req?.headers || {};
  const UAParser = require('ua-parser-js');
  const ua = new UAParser(headers['user-agent'] || '').getResult();
  return {
    ipAddress: req?.ip || req?.connection?.remoteAddress,
    deviceId: headers['x-device-id'] ? String(headers['x-device-id']).slice(0, 255) : undefined,
    deviceName: headers['x-device-name'] || `${ua.device.vendor || ua.os.name || ''} ${ua.device.model || ''}`.trim(),
    os: `${ua.os.name || ''} ${ua.os.version || ''}`.trim(),
    browser: `${ua.browser.name || ''} ${ua.browser.version || ''}`.trim(),
    location: headers['x-device-location'],
  };
}
