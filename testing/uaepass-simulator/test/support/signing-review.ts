import assert from 'node:assert/strict';
import type { Send } from './send.js';

const reviewPath = '/trustedx-resources/esignsp/v2/ui';
const authenticationPath = '/trustedx-authserver/digitalid-idp/authentication';
const flowPath = '/trustedx-authserver/digitalid-idp/oauth/authz/flow';
const signingPaths = new Set([
  reviewPath,
  '/trustedx-authserver/oauth/main-as',
  '/trustedx-authserver/digitalid-idp/oauth/main-as',
  authenticationPath,
  flowPath,
]);

function nextUrl(current: URL, response: Response): URL {
  assert.equal(response.status, 302);
  const next = new URL(response.headers.get('location')!);
  assert.equal(next.origin, current.origin);
  return next;
}

export async function loadSigningReview(send: Send, approval: string | URL): Promise<{ url: URL; response: Response }> {
  let url = new URL(approval);
  let response = await send(url);
  for (let step = 0; step < 10; step++) {
    if (url.pathname === reviewPath && url.searchParams.size === 1 && url.searchParams.has('csrf_token')) {
      return { url, response };
    }
    if (response.status === 302) {
      url = nextUrl(url, response);
      assert.ok(signingPaths.has(url.pathname), url.pathname);
      response = await send(url);
      continue;
    }
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal(url.pathname, authenticationPath);
    const fields = Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]+)">/g)]
      .map(([, name, value]) => [name, value]));
    assert.ok(fields.response);
    const action = html.match(/<form[^>]* action="([^"]+)"/)?.[1];
    assert.equal(action, authenticationPath);
    response = await send(new URL(action, url), fields);
  }
  assert.fail('The signing review did not open.');
}

export async function openSigningReview(send: Send, approval: string | URL) {
  const { url, response } = await loadSigningReview(send, approval);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Document agreement/);
  return { url, html };
}

export async function acceptSigningReview(send: Send, review: URL) {
  const agreement = new URL(review);
  agreement.searchParams.set('agree', 'true');
  agreement.searchParams.set('show_signing_details', 'false');
  assert.equal((await send(agreement)).status, 200);
  const poll = new URL(review);
  poll.searchParams.set('_', '1');
  assert.equal((await send(poll)).status, 200);
  let response = await send(review);
  for (const path of [
    '/trustedx-authserver/oauth/main-as',
    '/trustedx-authserver/digitalid-idp/oauth/main-as',
  ]) {
    const next = nextUrl(review, response);
    assert.equal(next.pathname, path);
    response = await send(next);
  }
  const consent = nextUrl(review, response);
  assert.ok([authenticationPath, flowPath].includes(consent.pathname));
  return send(consent);
}
