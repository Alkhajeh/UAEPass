// Drives the simulator's synthetic browser UI while the C# SDK makes every backend request.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import registration from '../../../testing/uaepass-simulator/registration.example.json' with { type: 'json' };
import { startStandalone } from '../../../testing/uaepass-simulator/dist/src/standalone.js';
import { simulatedPdf } from '../../../testing/uaepass-simulator/dist/src/shared/pdf.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../../../testing/uaepass-simulator/dist/test/support/browser-auth.js';
import { loadSigningReview, acceptSigningReview } from '../../../testing/uaepass-simulator/dist/test/support/signing-review.js';
import { submitAdvancedPhone, submitQualifiedPassword } from '../../../testing/uaepass-simulator/dist/test/support/signing-consent.js';

const [persona, decision] = process.argv.slice(2);
const server = await startStandalone({ port: 0, registration });
const cookies = new Map();
async function send(path, fields) {
  const url = new URL(path, server.origin);
  assert.equal(url.origin, server.origin);
  const response = await fetch(url, {
    redirect: 'manual', method: fields ? 'POST' : 'GET',
    headers: { Cookie: [...cookies.values()].join('; '), ...(fields && { Origin: server.origin }) },
    ...(fields && { body: new URLSearchParams(fields) }),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';')[0];
    const name = pair.split('=')[0];
    if (/; Max-Age=0\b/i.test(cookie)) cookies.delete(name);
    else cookies.set(name, pair);
  }
  return response;
}

function location(response) {
  assert.equal(response.status, 302);
  return new URL(response.headers.get('location'));
}

const lines = createInterface({ input: process.stdin });
try {
  const authorize = new URL('/idshub/authorize', server.origin);
  authorize.search = new URLSearchParams({
    client_id: registration.auth.clientId, redirect_uri: registration.auth.redirectUri,
    response_type: 'code', scope: 'urn:uae:digitalid:profile:general', state: 'test-state',
    acr_values: 'urn:safelayer:tws:policies:authentication:level:low',
  });
  const login = location(await send(location(await send(authorize))));
  const form = browserSignInFields(await (await send(login)).text(), persona);
  const waiting = location(await send('/commonauth', form));
  const routes = readBrowserWaiting(await (await send(waiting)).text(), waiting);
  const resumed = await submitBrowserDecision(send, routes, 'approve');
  const callback = location(await send(location(resumed)));
  assert.equal(callback.searchParams.get('state'), 'test-state');
  assert.equal(callback.origin + callback.pathname, registration.auth.redirectUri);
  // stdout is a private pipe to the test process.
  process.stdout.write(JSON.stringify({
    origin: server.origin, registration, code: callback.searchParams.get('code'),
    pdf: simulatedPdf('sample', 'dotnet').toString('base64'),
  }) + '\n');

  for await (const approvalUrl of lines) {
    if (approvalUrl === 'done') break;
    const { url } = await loadSigningReview(send, approvalUrl);
    let finish;
    if (decision === 'cancel') {
      finish = await send(url, { decision: 'cancel' });
    } else {
      const consent = location(await acceptSigningReview(send, url));
      finish = persona === 'sop2' ? await submitAdvancedPhone(send, consent) : await submitQualifiedPassword(send, consent);
    }
    const finishUrl = location(finish);
    assert.equal(finishUrl.origin + finishUrl.pathname, registration.signing.finishCallbackUrl);
    process.stdout.write(finishUrl.searchParams.get('status') + '\n');
  }
} finally {
  lines.close();
  await server.close();
}
