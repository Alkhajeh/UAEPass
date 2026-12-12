import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { request } from 'node:http';
import { type TestContext, test } from 'node:test';
import { localBrowser } from './support/sdk-browser.js';
import { simulatedPdf } from '../src/shared/pdf.js';
import { type Registration, startStandalone } from '../src/standalone.js';
import { submitAdvancedPhone, submitQualifiedPassword } from './support/signing-consent.js';
import { acceptSigningReview, openSigningReview } from './support/signing-review.js';
import { browserSignInFields, hiddenInputs, readBrowserWaiting, submitBrowserDecision } from './support/browser-auth.js';
import { soapRequest } from './support/signing-soap.js';
import { readSoapXml, xmlChild } from '../src/shared/soap-xml.js';
import { soapShapes, staging } from './support/fixtures.js';

/** A created signer process, as the API returns it. */
interface CreatedProcess {
  id: string;
  self: string;
  documents: [{ url: string; content: string }];
  tasks: { pending: [{ url: string }] };
}

const defaultAppRegistration: Registration = {
  auth: {
    clientId: 'standalone-playground', clientSecret: 'synthetic-playground-secret',
    redirectUri: 'http://localhost:8910/login/returned', logoutRedirectUri: 'http://localhost:8910/signed-out',
  },
  signing: {
    clientId: 'standalone-signing', clientSecret: 'synthetic-signing-secret',
    finishCallbackUrl: 'http://localhost:8910/signing/returned',
  },
};

async function openPlayground(t: TestContext, registration?: Registration) {
  const server = await startStandalone({ port: 0, registration, recordRequests: true });
  t.after(server.close);
  return { ...server, ...localBrowser(server.origin) };
}

type Playground = Awaited<ReturnType<typeof openPlayground>>;

function location(response: Response, path: string, status = 303) {
  assert.equal(response.status, status);
  const url = new URL(response.headers.get('Location')!);
  assert.equal(url.pathname, path);
  return url;
}

async function loginUrl(playground: Playground, authorize: string | URL) {
  const identity = location(await playground.send(authorize), '/oauth2/authorize', 302);
  return location(await playground.send(identity), '/authenticationendpoint/login.do', 302);
}

async function signIn(
  playground: Playground,
  { persona = 'sop3', decision, startUrl }: { persona?: string; decision: 'approve' | 'decline' | 'cancel'; startUrl?: URL },
) {
  const authorize = startUrl ?? location(await playground.send('/playground'), '/idshub/authorize');
  const login = await loginUrl(playground, authorize);
  const picker = await (await playground.send(login)).text();
  assert.match(picker, /<h1>Login to UAE PASS<\/h1>/);
  assert.match(picker, /SOP1 Basic[\s\S]*SOP2 Advanced[\s\S]*SOP3 Qualified/);
  const selected = await playground.send('/commonauth', browserSignInFields(picker, persona));
  const waiting = location(selected, '/authenticationendpoint/polling.jsp', 302);
  assert.equal(selected.headers.has('set-cookie'), false);
  const waitingPage = await playground.send(waiting);
  assert.equal(waitingPage.status, 200);
  const html = await waitingPage.text();
  assert.match(html, /Approve Login Request[\s\S]*Waiting for approval[\s\S]*Simulated phone/);
  const remaining = Number(html.match(/data-timeout="(\d+)"/)?.[1]);
  assert.ok(remaining > 4 * 60 * 1000 && remaining <= 5 * 60 * 1000);
  const routes = readBrowserWaiting(html, waiting);
  let returned = await submitBrowserDecision(playground.send, routes, decision);
  if (decision === 'approve') {
    returned = await playground.send(location(returned, '/oauth2/authorize', 302));
  }
  const callback = location(returned, '/playground/auth/callback', 302);
  assert.equal(callback.searchParams.get('state'), authorize.searchParams.get('state'));
  const replay = await playground.send('/commonauth', routes.resumeFields);
  const retry = location(replay, '/authenticationendpoint/retry.do', 302);
  assert.equal(retry.searchParams.get('status'), 'authentication.context.null');
  assert.equal(retry.searchParams.has('code'), false);
  return callback;
}

async function signOut(playground: Playground) {
  const logout = location(await playground.send('/playground/sign-out', {}), '/idshub/logout');
  const clearSession = location(await playground.send(logout), '/commonauth', 302);
  const finish = location(await playground.send(clearSession), '/trustedx-authserver/digitalid-idp/logout', 302);
  return location(await playground.send(finish), '/playground', 302);
}

async function signedIn(playground: Playground, persona: string, startUrl?: URL) {
  const callback = await signIn(playground, { persona, decision: 'approve', ...(startUrl && { startUrl }) });
  assert.ok(callback.searchParams.get('code'));
  const home = location(await playground.send(callback), '/playground');
  return (await playground.send(home)).text();
}

test('playground face decisions preserve the signed-in account and a pending signing request', async t => {
  const playground = await openPlayground(t);
  const { send, cookies } = playground;
  assert.match(await (await send('/')).text(), /localhost:8910\/face\/returned/);
  assert.match(await signedIn(playground, 'sop2'), /Verify face/);
  const session = cookies.get('uaepass_playground');
  const providerSession = cookies.get('uaepass_simulator_session');
  await startSigning(playground, 'advanced');
  for (const [decision, result] of [
    ['approve', 'succeeded'], ['fail', 'failed'], ['cancel', 'was canceled'], ['other', 'failed'],
  ] as const) {
    const start = location(await send('/playground/face', {}), '/idshub/authorize');
    assert.ok(start.searchParams.get('username') === '784190000000002');
    if (decision === 'other') start.searchParams.set('username', '784190000000003');
    const identity = location(await send(start), '/oauth2/authorize', 302);
    const phone = await send(identity);
    assert.equal(phone.status, 200);
    const form = hiddenInputs(await phone.text());
    const response = await send('/_simulator/face-verification', {
      ...form, decision: decision === 'other' ? 'approve' : decision,
    });
    const callback = location(response, '/playground/face/callback', 302);
    assert.equal((await send('/playground/face/callback?state=stale')).status, 400);
    const home = location(await send(callback), '/playground');
    assert.equal((await send(callback)).status, 400);
    const content = await (await send(home)).text();
    assert.ok(content.includes(`Face verification ${result}.`));
    assert.match(content, /SOP2 Advanced/);
    assert.match(content, /Return to signing approval/);
    assert.ok(cookies.get('uaepass_playground') === session);
    assert.ok(cookies.get('uaepass_simulator_session') === providerSession);
  }
});

test('playground only offers face verification with a face client and an IDN', async t => {
  const legacy = await openPlayground(t, defaultAppRegistration);
  assert.doesNotMatch(await signedIn(legacy, 'sop3'), /Verify face/);
  assert.equal((await legacy.send('/playground/face', {})).status, 403);
  const basic = await openPlayground(t);
  assert.doesNotMatch(await signedIn(basic, 'sop1'), /Verify face/);
  assert.equal((await basic.send('/playground/face', {})).status, 403);
});

async function startSigning(playground: Playground, level: string) {
  const approval = location(await playground.send('/playground/sign', { level }), '/trustedx-resources/esignsp/v2/ui');
  const { url: review, html } = await openSigningReview(playground.send, approval);
  const previewPath = html.match(/href="([^"\s]*\/ui\/documents\/0[^"\s]*)"/)?.[1];
  assert.ok(previewPath);
  const document = await playground.send(previewPath);
  assert.equal(document.headers.get('content-type'), 'application/pdf');
  assert.match(await document.text(), /^%PDF-[\s\S]*Simulated sample PDF/);
  return { approval, review };
}

test('the standalone home links to the playground without starting sign-in', async (t) => {
  const playground = await openPlayground(t);
  const home = await playground.send('/');
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('Cache-Control'), 'no-store');
  assert.equal(home.headers.has('Location'), false);
  assert.equal(home.headers.has('Set-Cookie'), false);
  const html = await home.text();
  assert.match(html, /<a\b[^>]*href="\/playground">Open playground<\/a>/);
});

for (const [level, persona] of [['qualified', 'sop3'], ['advanced', 'sop2']] as const) {
  test(`standalone browser workflow completes ${level} signing and logout`, async (t) => {
    const playground = await openPlayground(t);
    assert.match(await signedIn(playground, persona), /Signed in as/);
    const { approval, review } = await startSigning(playground, level);
    const id = approval.searchParams.get('signerProcessId');
    assert.ok(id);
    const earlyCallback = await playground.send(`/playground/signing/finish?signer_process_id=${id}&status=finished`);
    assert.match(await (await playground.send(location(earlyCallback, '/playground'))).text(), /Waiting for signing approval/);
    assert.equal((await playground.send('/playground/download.pdf')).status, 404);

    const skippedAgreement = new URL(review);
    skippedAgreement.searchParams.set('_', '1');
    assert.equal((await playground.send(skippedAgreement)).status, 400);
    const consentPath = '/trustedx-authserver/digitalid-idp/' +
      (level === 'qualified' ? 'signatureConsent.xhtml' : 'mobileIdWaitForAuthn.xhtml');
    const directConsent = new URL(consentPath + '?iid=' + id, approval);
    const sign = { decision: 'sign' };
    assert.equal((await playground.send(directConsent, sign)).status, 404);

    const consent = location(await acceptSigningReview(playground.send, review), consentPath, 302);
    assert.ok(consent.searchParams.get('iid'));
    assert.notEqual(consent.searchParams.get('iid'), id);
    const consentResponse = await playground.send(consent);
    assert.equal(consentResponse.headers.get('Content-Security-Policy'), null);
    const consentPage = await consentResponse.text();
    assert.doesNotMatch(consentPage, /Signing PIN/i);
    if (level === 'advanced') {
      assert.match(consentPage, /Waiting for approval/);
      assert.doesNotMatch(consentPage, /Signing password/i);
    } else {
      assert.match(consentPage, /Signing password/);
      assert.doesNotMatch(consentPage, /Simulated phone|Waiting for approval/i);
    }
    const inputTypes = [...consentPage.matchAll(/<input\b[^>]*>/gi)]
      .map(([input]) => input.match(/\btype="([^"]+)"/i)?.[1])
      .filter((type) => type !== 'hidden');
    assert.deepEqual(inputTypes, level === 'advanced' ? ['checkbox'] : ['password']);
    assert.equal((await playground.send('/playground/download.pdf')).status, 404);
    const submission = level === 'advanced'
      ? await submitAdvancedPhone(playground.send, consent)
      : await submitQualifiedPassword(playground.send, consent);
    const finish = location(submission, '/playground/signing/finish', 302);
    assert.equal(finish.searchParams.get('signer_process_id'), id);
    const home = location(await playground.send(finish), '/playground');
    assert.match(await (await playground.send(home)).text(), /Simulated PDF verified/);
    const pdf = await playground.send('/playground/download.pdf');
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-disposition'), 'attachment; filename="simulated-signed.pdf"');
    assert.match(await pdf.text(), /^%PDF-[\s\S]*Simulated finalized PDF/);
    assert.deepEqual(playground.requests.filter(({ soapAction, method }) => soapAction || method === 'DELETE')
      .map(({ soapAction, method, status }) => [soapAction ?? method, status]), [['Update', 200], ['Verify', 200], ['DELETE', 204]]);

    const signedOut = await signOut(playground);
    assert.equal(playground.cookies.has('uaepass_playground'), false);
    assert.equal(playground.cookies.has('uaepass_simulator_session'), false);
    const picker = await loginUrl(playground, location(await playground.send(signedOut), '/idshub/authorize'));
    assert.match(await (await playground.send(picker)).text(), /<h1>Login to UAE PASS<\/h1>/);
    assert.equal((await playground.send('/playground/download.pdf')).status, 404);
  });
}

test('standalone can cancel sign-in or signing and enforce persona eligibility', async (t) => {
  const playground = await openPlayground(t);
  const callback = await signIn(playground, { decision: 'cancel' });
  assert.equal(callback.searchParams.get('error'), 'cancelledOnApp');
  const retry = location(await playground.send(callback), '/idshub/authorize');
  assert.notEqual(retry.searchParams.get('state'), callback.searchParams.get('state'));
  const retryPage = await (await playground.send(await loginUrl(playground, retry))).text();
  assert.match(retryPage, /<h1>Login to UAE PASS<\/h1>[\s\S]*Sign-in was canceled/);
  assert.equal(playground.requests.some(({ pathname }) => pathname === '/idshub/token'), false);

  const declined = await signIn(playground, { decision: 'decline', startUrl: retry });
  assert.equal(declined.searchParams.get('error'), 'cancelledOnApp');
  const afterDecline = location(await playground.send(declined), '/idshub/authorize');
  assert.match(await (await playground.send(await loginUrl(playground, afterDecline))).text(), /Sign-in was canceled/);
  assert.match(await signedIn(playground, 'sop1', afterDecline), /Choose a signing-capable account/);
  assert.equal((await playground.send('/playground/sign', { level: 'qualified' })).status, 403);
  await signOut(playground);
  await signedIn(playground, 'sop2');
  assert.equal((await playground.send('/playground/sign', { level: 'qualified' })).status, 403);

  const { review } = await startSigning(playground, 'advanced');
  const finish = location(await playground.send(review, { decision: 'cancel' }), '/playground/signing/finish', 302);
  const home = location(await playground.send(finish), '/playground');
  assert.match(await (await playground.send(home)).text(), /Signing was canceled/);
  assert.equal((await playground.send('/playground/download.pdf')).status, 404);
  assert.equal(playground.requests.some(({ soapAction }) => soapAction), false);
});

test('standalone rejects unregistered hosts, cross-origin forms and unrelated callbacks', async (t) => {
  const playground = await openPlayground(t);
  const picker = await loginUrl(playground, location(await playground.send('/playground'), '/idshub/authorize'));
  const signInPage = await playground.send(picker);
  assert.equal(signInPage.headers.get('referrer-policy'), 'same-origin');
  const mark = (await signInPage.text()).match(/<img src="([^"]+)"/)?.[1];
  assert.ok(mark);
  assert.equal((await playground.send(mark)).headers.get('content-type'), 'image/png');
  const otherHost = playground.origin.replace('localhost', '127.0.0.1');
  assert.equal((await fetch(otherHost)).status, 403);
  assert.equal((await fetch(new URL('/commonauth', playground.origin), {
    method: 'POST', headers: { Origin: 'https://outside.invalid' }, redirect: 'manual',
  })).status, 403);
  const callback = await signIn(playground, { persona: 'sop3', decision: 'approve' });
  callback.searchParams.set('state', 'different-state');
  assert.equal((await playground.send(callback)).status, 400);
  assert.equal(playground.requests.some(({ pathname }) => pathname === '/idshub/token'), false);
});

test('standalone rejects TRACE with 405 over localhost', async (t) => {
  const provider = await openPlayground(t);
  for (const path of ['/idshub/authorize', '/oauth2/authorize']) {
    // Fetch rejects TRACE before sending it, so use the HTTP transport directly.
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const trace = request(new URL(path, provider.origin), { method: 'TRACE', family: 4 }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      trace.on('error', reject);
      trace.end();
    });
    assert.equal(status, 405, path);
  }
});

test('standalone accepts an authorization form posted from the registered app origin', async (t) => {
  const provider = await openPlayground(t);
  const callback = defaultAppRegistration.auth.redirectUri;
  const app = new URL(callback).origin;
  const post = (path: string, source: string) => fetch(new URL(path, provider.origin), {
    method: 'POST', headers: { Origin: source, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: defaultAppRegistration.auth.clientId, redirect_uri: callback, response_type: 'code',
      acr_values: 'urn:safelayer:tws:policies:authentication:level:low', state: 'external-form-state', scope: 'openid',
    }), redirect: 'manual',
  });
  const start = location(await post('/oauth2/authorize', app), '/authenticationendpoint/login.do', 302);
  assert.equal(start.searchParams.get('state'), 'external-form-state');
  assert.equal(start.searchParams.get('redirect_uri'), callback);
  assert.equal((await post('/oauth2/authorize', 'http://localhost:8911')).status, 403);
  assert.equal((await post('/commonauth', app)).status, 403);
});

test('standalone serves authentication preflights from the registered localhost app', async (t) => {
  const provider = await openPlayground(t);
  const app = new URL(defaultAppRegistration.auth.redirectUri).origin;
  const headers = {
    Origin: app, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type',
  };
  const preflight = (path: string, source = app) => fetch(new URL(path, provider.origin), {
    method: 'OPTIONS', headers: { ...headers, Origin: source }, redirect: 'manual',
  });
  for (const path of ['/oauth2/token', '/oauth2/token/', '/oauth2/userinfo', '/oauth2/introspect', '/oauth2/jwks']) {
    const response = await preflight(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Vary'), 'Origin');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), app);
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(response.headers.get('Access-Control-Allow-Methods'), staging.authenticationBrowserOrigins.identity.methods);
    assert.equal(response.headers.get('Access-Control-Allow-Headers'), 'authorization,content-type');
    assert.equal(await response.text(), '');
  }
  const jwks = new URL('/oauth2/jwks', provider.origin);
  for (const [accept, status] of [['application/json', 200], ['application/xml', 406]] as const) {
    const response = await fetch(jwks, { headers: { Origin: app, Accept: accept } });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), staging.authenticationBrowserOrigins.identity.ordinaryAllowOrigin);
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(response.headers.get('Vary'), null);
  }
  const gateway = await preflight('/idshub/userinfo');
  assert.equal(gateway.status, 204);
  assert.equal(gateway.headers.get('Origin'), app);
  assert.equal(gateway.headers.get('Access-Control-Allow-Origin'), null);
  for (const path of ['/idshub/authorize', '/idshub/logout']) {
    const response = await preflight(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Allow'), 'HEAD, GET, OPTIONS');
    assert.equal(response.headers.get('Origin'), null);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(await response.text(), 'HEAD, GET, OPTIONS');
  }
  assert.equal((await preflight('/oauth2/token', 'http://localhost:8911')).status, 403);
  assert.equal((await preflight('/commonauth')).status, 403);
  assert.equal((await preflight('/playground')).status, 403);
});

test('standalone UserInfo preserves untyped response bytes and sandboxes reflected documents', async (t) => {
  const provider = await openPlayground(t);
  const body = new Uint8Array([0x73, 0x00, 0x80, 0xff]);
  const response = await fetch(new URL('/idshub/userinfo', provider.origin), { method: 'POST', body });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), null);
  assert.equal(response.headers.get('Content-Security-Policy'), "sandbox; default-src 'none'");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), body);
});

test('an app can share the simulator with the playground using the exact default callbacks', async (t) => {
  await verifySharedRegistration(await openPlayground(t), defaultAppRegistration);
});

test('an app can share the simulator with the playground using its custom registration', async (t) => {
  const registration: Registration = {
    auth: {
      clientId: 'external-auth', clientSecret: 'fixture-secret',
      redirectUri: 'http://localhost:8912/login/returned?flow=reset%20profile&flag&tag=alpha&tag=beta',
      logoutRedirectUri: 'http://localhost:8912/signed-out?flow=reset%20profile&source=demo',
    },
    signing: {
      clientId: 'external-signing', clientSecret: 'fixture-signing-secret',
      finishCallbackUrl: 'http://localhost:8911/signing/returned',
    },
  };
  await verifySharedRegistration(await openPlayground(t, registration), registration);
});

async function verifySharedRegistration(provider: Playground, registration: Registration) {
  const home = await provider.send('/');
  assert.equal(home.status, 200);
  const html = await home.text();
  for (const value of [registration.auth.clientId, registration.auth.clientSecret, registration.auth.redirectUri,
    registration.auth.logoutRedirectUri, ...Object.values(registration.signing)]) {
    assert.ok(html.includes(`<code>${value.replaceAll('&', '&amp;')}</code>`));
  }
  assert.ok(!html.includes(`<code>${provider.origin}/playground`));
  const authorize = new URL('/idshub/authorize', provider.origin);
  authorize.search = String(new URLSearchParams({
    client_id: registration.auth.clientId, redirect_uri: registration.auth.redirectUri,
    response_type: 'code', state: 'external-state', scope: 'urn:uae:digitalid:profile:general',
    acr_values: 'urn:safelayer:tws:policies:authentication:level:low',
  }));
  const wrongAuthorize = new URL(authorize);
  wrongAuthorize.searchParams.set('redirect_uri', registration.auth.redirectUri + '/');
  const wrongIdentity = location(await provider.send(wrongAuthorize), '/oauth2/authorize', 302);
  const rejected = location(await provider.send(wrongIdentity), '/authenticationendpoint/oauth2_error.do', 302);
  assert.equal(rejected.searchParams.get('oauthErrorCode'), 'invalid_callback');
  assert.equal(rejected.searchParams.get('oauthErrorMsg'), 'callback.not.match');

  const login = await loginUrl(provider, authorize);
  const picker = await (await provider.send(login)).text();
  const selected = await provider.send('/commonauth', browserSignInFields(picker, 'sop2'));
  const waiting = location(selected, '/authenticationendpoint/polling.jsp', 302);
  const waitingHtml = await (await provider.send(waiting)).text();
  const remaining = Number(waitingHtml.match(/data-timeout="(\d+)"/)?.[1]);
  assert.ok(remaining > 4 * 60 * 1000 && remaining <= 5 * 60 * 1000);
  const routes = readBrowserWaiting(waitingHtml, waiting);
  const decision = await submitBrowserDecision(provider.send, routes, 'approve');
  const resume = location(decision, '/oauth2/authorize', 302);
  const registeredCallback = registration.auth.redirectUri;
  const encodedCallback = registeredCallback.includes('?');
  const callbackPrefix = registeredCallback + (encodedCallback ? '&' : '?');
  const returned = await provider.send(resume);
  const callback = location(returned, '/login/returned', 302);
  assert.ok(returned.headers.get('Location')?.startsWith(callbackPrefix));
  assert.equal(callback.searchParams.get('state'), 'external-state');

  function requestToken(path: string, query: Record<string, string>, client: { clientId: string; clientSecret: string }) {
    const url = new URL(path, provider.origin);
    url.search = String(new URLSearchParams(query));
    return fetch(url, {
      method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64') },
    });
  }

  async function token(path: string, query: Record<string, string>, client: { clientId: string; clientSecret: string }) {
    const response = await requestToken(path, query, client);
    assert.equal(response.status, 200);
    return { Authorization: 'Bearer ' + (await response.json() as { access_token: string }).access_token };
  }

  const grant = { grant_type: 'authorization_code', code: callback.searchParams.get('code')! };
  const wrongExchange = await requestToken('/idshub/token', {
    ...grant, redirect_uri: encodedCallback ? registeredCallback.replace('%20', '+') : provider.origin + '/playground/auth/callback',
  }, registration.auth);
  assert.equal(wrongExchange.status, 400);
  assert.deepEqual(await wrongExchange.json(), { error: 'invalid_grant', error_description: 'Callback url mismatch' });
  const revokedExchange = await requestToken('/idshub/token', { ...grant, redirect_uri: registration.auth.redirectUri }, registration.auth);
  assert.equal(revokedExchange.status, 400);
  assert.deepEqual(await revokedExchange.json(), {
    error: 'invalid_grant', error_description: 'Expired or Revoked authorization code received from token request',
  });
  const newIdentity = location(await provider.send(authorize), '/oauth2/authorize', 302);
  const newReturn = await provider.send(newIdentity);
  const newCallback = location(newReturn, '/login/returned', 302);
  assert.ok(newReturn.headers.get('Location')?.startsWith(callbackPrefix));
  const newCode = newCallback.searchParams.get('code');
  assert.ok(newCode && newCode !== grant.code);
  const authHeaders = await token('/idshub/token', {
    ...grant, code: newCode, redirect_uri: registration.auth.redirectUri,
  }, registration.auth);
  const userInfo = await fetch(provider.origin + '/idshub/userinfo', { headers: authHeaders });
  assert.equal(userInfo.status, 200);
  const profile = await userInfo.json() as Record<string, string>;
  assert.equal(profile.userType, 'SOP2');

  const signingHeaders = await token('/trustedx-authserver/oauth/main-as/token', {
    grant_type: 'client_credentials', scope: 'urn:safelayer:eidas:sign:process:document',
  }, registration.signing);
  const form = new FormData();
  const signatureField = 'ExternalSignature';
  const metadata = {
    process_type: 'urn:safelayer:eidas:processes:document:sign:esigp',
    finish_callback_url: registration.signing.finishCallbackUrl,
    labels: [['digitalid', 'server', 'advanced']],
    signer: {
      signature_policy_id: 'urn:safelayer:eidas:policies:sign:document:pdf',
      parameters: { type: 'pades-baseline', signature_field: { name: signatureField } },
    },
  };
  form.set('process', JSON.stringify({ ...metadata, finish_callback_url: registration.signing.finishCallbackUrl + '/' }));
  form.set('document', new Blob([simulatedPdf('sample', 'external-package')], { type: 'application/pdf' }), 'fixture.pdf');
  const processes = provider.origin + '/trustedx-resources/esignsp/v2/signer_processes';
  const wrongUpload = await fetch(processes, { method: 'POST', headers: signingHeaders, body: form });
  assert.equal(wrongUpload.status, 400);
  assert.deepEqual(await wrongUpload.json(), { error: 'invalid_request' });
  form.set('process', JSON.stringify(metadata));
  const created = await fetch(processes, {
    method: 'POST', headers: signingHeaders, body: form,
  });
  assert.equal(created.status, 201);
  const job = await created.json() as CreatedProcess;
  const processMetadata = await fetch(job.self, { headers: signingHeaders });
  assert.equal(processMetadata.status, 200);
  assert.deepEqual(await processMetadata.json(), job);
  const documentMetadata = await fetch(job.documents[0].url, { headers: signingHeaders });
  assert.equal(documentMetadata.status, 200);
  const documentDetails = await documentMetadata.json() as { signers: [{ parameters: { signature_field: { name: string } } }] };
  assert.equal(documentDetails.signers[0].parameters.signature_field.name, signatureField);
  const pendingContent = await fetch(job.documents[0].content, { method: 'HEAD', headers: signingHeaders });
  assert.equal(pendingContent.status, 200);
  assert.equal(pendingContent.headers.get('content-disposition'), 'attachment; filename=fixture.pdf');
  assert.equal(await pendingContent.text(), '');
  const { url: review } = await openSigningReview(provider.send, job.tasks.pending[0].url);
  const consent = location(await acceptSigningReview(provider.send, review),
    '/trustedx-authserver/digitalid-idp/mobileIdWaitForAuthn.xhtml', 302);
  const finish = location(await submitAdvancedPhone(provider.send, consent), '/signing/returned', 302);
  assert.equal(finish.origin + finish.pathname, registration.signing.finishCallbackUrl);
  assert.equal(finish.searchParams.get('signer_process_id'), job.id);
  assert.equal(finish.searchParams.get('status'), 'finished');
  const result = await fetch(job.self + '/result', { headers: signingHeaders });
  assert.deepEqual(await result.json(), { status: 'finished' });

  const document = await fetch(job.documents[0].content, { headers: signingHeaders });
  assert.equal(document.status, 200);
  assert.equal(document.headers.get('content-type'), 'application/pdf');

  const { soap, dss, css } = soapShapes.namespaces;
  async function validationOutputs(action: 'Update' | 'Verify', pdf: Buffer) {
    const response = await fetch(`${provider.origin}/trustedx-gw/SoapGateway`, soapRequest(action, pdf, registration.signing, signatureField));
    assert.equal(response.status, 200);
    const envelope = readSoapXml(await response.text());
    const verification = xmlChild(xmlChild(envelope, soap, 'Body'), dss, 'VerifyResponse');
    const result = xmlChild(verification, dss, 'Result');
    assert.equal(xmlChild(result, dss, 'ResultMinor')?.text, soapShapes.resultValues['dss:ResultMinor']);
    return xmlChild(verification, dss, 'OptionalOutputs');
  }

  const signedPdf = Buffer.from(await document.arrayBuffer());
  const updated = await validationOutputs('Update', signedPdf);
  const data = xmlChild(xmlChild(updated, dss, 'DocumentWithSignature'), dss, 'XMLData');
  const finalizedData = xmlChild(data, dss, 'Base64Data');
  assert.ok(finalizedData);
  const finalizedPdf = Buffer.from(finalizedData.text, 'base64');
  assert.match(finalizedPdf.toString('latin1'), /^%PDF-[\s\S]*Simulated finalized PDF/);
  const checked = await validationOutputs('Verify', finalizedPdf);
  assert.equal(xmlChild(checked, css, 'PdfFieldLabel')?.text, signatureField);
  assert.match(xmlChild(checked, dss, 'SignerIdentity')?.text ?? '', new RegExp(`,serialNumber=${profile.idn},C=AE$`));

  assert.equal((await fetch(job.self, { method: 'DELETE', headers: signingHeaders })).status, 204);
  assert.equal((await fetch(job.self + '/result', { headers: signingHeaders })).status, 410);

  const playgroundAuthorize = location(await provider.send('/playground'), '/idshub/authorize');
  assert.equal(playgroundAuthorize.searchParams.get('client_id'), registration.auth.clientId);
  const playgroundIdentity = location(await provider.send(playgroundAuthorize), '/oauth2/authorize', 302);
  const playgroundCallback = location(await provider.send(playgroundIdentity), '/playground/auth/callback', 302);
  const playgroundHome = location(await provider.send(playgroundCallback), '/playground');
  assert.match(await (await provider.send(playgroundHome)).text(), /Signed in as/);
  const { review: playgroundReview } = await startSigning(provider, 'advanced');
  const playgroundConsent = location(await acceptSigningReview(provider.send, playgroundReview),
    '/trustedx-authserver/digitalid-idp/mobileIdWaitForAuthn.xhtml', 302);
  const playgroundFinish = location(await submitAdvancedPhone(provider.send, playgroundConsent), '/playground/signing/finish', 302);
  const playgroundResult = location(await provider.send(playgroundFinish), '/playground');
  assert.match(await (await provider.send(playgroundResult)).text(), /Simulated PDF verified/);

  const wrongLogout = new URL('/trustedx-authserver/digitalid-idp/logout', provider.origin);
  wrongLogout.searchParams.set('redirect_uri', registration.auth.logoutRedirectUri + '/');
  assert.equal((await provider.send(wrongLogout)).status, 400);
  const logout = new URL('/idshub/logout', provider.origin);
  logout.searchParams.set('redirect_uri', registration.auth.logoutRedirectUri);
  const clearSession = location(await provider.send(logout), '/commonauth', 302);
  const finishLogout = location(await provider.send(clearSession), '/trustedx-authserver/digitalid-idp/logout', 302);
  const logoutReturn = await provider.send(finishLogout);
  location(logoutReturn, '/signed-out', 302);
  assert.equal(logoutReturn.headers.get('Location'), registration.auth.logoutRedirectUri);
  assert.match(await (await provider.send(await loginUrl(provider, authorize))).text(), /Login to UAE PASS/);
  const userInfoAfterLogout = await fetch(provider.origin + '/idshub/userinfo', { headers: authHeaders });
  assert.equal(userInfoAfterLogout.status, 200);
  assert.deepEqual(await userInfoAfterLogout.json(), profile);
}
