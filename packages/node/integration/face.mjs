import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUaePassClient, createUaePassFaceVerificationClient } from '../dist/index.js';
import registration from '../../../testing/uaepass-simulator/registration.example.json' with { type: 'json' };
import { startStandalone } from '../../../testing/uaepass-simulator/dist/src/standalone.js';
import { localBrowser } from '../../../testing/uaepass-simulator/dist/test/support/sdk-browser.js';

test('verify a fresh face code over HTTP against the signed-in IDN', async t => {
  const server = await startStandalone({ port: 0, registration });
  t.after(server.close);
  const browser = localBrowser(server.origin);
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (url.origin === server.origin) return localFetch(url, init);
    assert.equal(url.origin, 'https://stg-id.uaepass.ae');
    return localFetch(new URL(url.pathname + url.search, server.origin), init);
  });

  const auth = createUaePassClient({ environment: 'staging', ...registration.auth });
  const face = createUaePassFaceVerificationClient({ environment: 'staging', ...registration.faceVerification });
  const loginCode = await browser.signIn(registration.auth, 'sop2');
  const { idn } = await auth.getUserInfoFromCode(loginCode);
  assert.ok(idn);

  const code = await browser.approveFace(registration.faceVerification, idn);
  assert.equal(await face.verify({ code, expectedIdn: idn }), undefined);
  const otherCode = await browser.approveFace(registration.faceVerification, '784190000000003');
  await assert.rejects(face.verify({ code: otherCode, expectedIdn: idn }), { code: 'identity_mismatch' });
});
