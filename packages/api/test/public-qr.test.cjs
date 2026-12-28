const test = require('node:test');
const assert = require('node:assert/strict');
const { PublicQrController } = require('../dist/public-qr.controller.js');

const read = async (file) => { const parts = []; for await (const c of file.getStream()) parts.push(c); return Buffer.concat(parts); };

test('invite QR is a PNG and differs per code', async () => {
  const qr = new PublicQrController();
  const a = await read(await qr.invite('ABC123')), b = await read(await qr.invite('XYZ789')), site = await read(await qr.invite());
  for (const png of [a, b, site]) assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.notDeepEqual(a, b);
});

test('invite QR refuses anything that is not a plain code', async () => {
  const qr = new PublicQrController();
  for (const bad of ['', 'https://evil.example', 'a b', 'a&x=1', 'x'.repeat(65), ['a']])
    await assert.rejects(() => qr.invite(bad), /Invalid invite code/);
});
