import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fingerprintImage, fingerprintPath } from '../../src/ui/page.js';

test('serves the shared 3x fingerprint PNG used by provider pages', async () => {
  const response = await fingerprintImage(new Request(new URL(fingerprintPath, 'http://localhost')));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
  const png = Buffer.from(await response.arrayBuffer());
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 144);
  assert.equal(png.readUInt32BE(20), 150);
});
