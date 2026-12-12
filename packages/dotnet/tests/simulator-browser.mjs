// Drives the simulator's synthetic browser UI while the C# SDK makes every backend request.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import registration from '../../../testing/uaepass-simulator/registration.example.json' with { type: 'json' };
import { startStandalone } from '../../../testing/uaepass-simulator/dist/src/standalone.js';
import { simulatedPdf } from '../../../testing/uaepass-simulator/dist/src/shared/pdf.js';
import { localBrowser } from '../../../testing/uaepass-simulator/dist/test/support/sdk-browser.js';
import { loadSigningReview, acceptSigningReview } from '../../../testing/uaepass-simulator/dist/test/support/signing-review.js';
import { submitAdvancedPhone, submitQualifiedPassword } from '../../../testing/uaepass-simulator/dist/test/support/signing-consent.js';

const [persona, decision] = process.argv.slice(2);
const server = await startStandalone({ port: 0, registration });
const { send, signIn, approveFace } = localBrowser(server.origin);

function location(response) {
  assert.equal(response.status, 302);
  return new URL(response.headers.get('location'));
}

const lines = createInterface({ input: process.stdin });
try {
  const code = await signIn(registration.auth, persona);
  // stdout is a private pipe to the test process.
  process.stdout.write(JSON.stringify({
    origin: server.origin, registration, code,
    pdf: simulatedPdf('sample', 'dotnet').toString('base64'),
  }) + '\n');

  for await (const approvalUrl of lines) {
    if (approvalUrl === 'done') break;
    if (approvalUrl.startsWith('face ')) {
      const faceCode = await approveFace(registration.faceVerification, approvalUrl.slice(5));
      process.stdout.write(faceCode + '\n');
      continue;
    }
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
