import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { basicCredentials } from '../../src/shared/http.js';
import { appOrigin, auth, exchangeAt, uuid, setup, assertExpiredAuthorizationResume, assertPassiveRequestCookies, assertResponse, redirectTo, submitAuthentication, type Harness } from '../support/contract.js';
import { staging, personas } from '../support/fixtures.js';

// Installed-app sign-in: the uaepass:// handoff, the app response, and late approval.

interface NativeHandoff {
  request: string;
  pageCookie: string;
  decision: URL;
  success: URL;
  failure: URL;
}

async function openNativeHandoff(
  harness: Harness, language: string, scope?: string, extra: Record<string, string | undefined> = {},
): Promise<NativeHandoff> {
  const browser = staging.browserAuthentication;
  const contract = staging.nativeAuthentication;
  const start = harness.client.authorize('native-test-state');
  start.searchParams.set('acr_values', contract.acrValues);
  start.searchParams.set('ui_locales', language);
  if (scope !== undefined) start.searchParams.set('scope', scope);
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) start.searchParams.delete(name);
    else start.searchParams.set(name, value);
  }
  const oauthEntry = redirectTo(await harness.send(start), browser.entry, browser.entry.origin);
  assert.deepEqual(Object.fromEntries(oauthEntry.searchParams), Object.fromEntries(start.searchParams));
  const queryFields = [...new Set([...browser.login.queryFields, ...contract.waiting.additionalQueryFields, ...Object.keys(extra)])]
    .filter(name => !Object.hasOwn(extra, name) || extra[name] !== undefined).sort();
  const waiting = redirectTo(await harness.send(oauthEntry), { ...contract.waiting, queryFields }, contract.waiting.origin);
  for (const [name, value] of Object.entries(extra)) assert.equal(waiting.searchParams.get(name), value ?? null);
  const response = await harness.send(waiting);
  assert.equal(response.status, 200);
  const pageCookie = response.headers.getSetCookie()[0]?.split(';', 1)[0];
  assert.ok(pageCookie);
  assert.match(response.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  for (const [name, value] of Object.entries(contract.waiting.headers)) {
    assert.equal(response.headers.get(name), value);
  }
  const html = await response.text();
  assert.match(html, language === 'ar' ? /<html lang="ar" dir="rtl">/ : /<html lang="en">/);
  const contextLink = html.match(/data-login-context="([^"]+)"/)?.[1];
  assert.ok(contextLink);
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script);
  const requests: Promise<Response>[] = [];
  runInNewContext(script, {
    URL, location: waiting, Date: { now: () => 1 },
    document: { querySelector: () => ({ dataset: { loginContext: contextLink.replaceAll('&amp;', '&') } }) },
    fetch(url: URL, init: RequestInit) {
      assert.equal(url.pathname, browser.loginContext.path);
      assert.deepEqual([...url.searchParams.keys()].sort(), browser.loginContext.queryFields);
      assert.deepEqual([...url.searchParams.keys()], browser.loginContext.queryOrder);
      assert.equal(url.searchParams.get('_'), '1');
      assert.deepEqual(Object.fromEntries(new Headers(init.headers)), browser.ajaxRequestHeaders);
      const response = harness.send(url, init);
      requests.push(response);
      return response;
    },
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(await assertResponse(await requests[0]!, browser.loginContext), { status: 'success' });
  const link = html.match(/href="(uaepass:[^"]+)"/)?.[1];
  assert.ok(link);
  const handoff = new URL(link.replaceAll('&amp;', '&'));
  assert.ok(handoff.href.startsWith(contract.handoffLinkPrefix + '/'));
  assert.equal(handoff.pathname.split('/').filter(Boolean).length, contract.handoffPathSegments);
  assert.deepEqual([...handoff.searchParams.keys()].sort(), contract.handoffQueryFields);

  const request = waiting.searchParams.get('sessionDataKey');
  assert.ok(request);
  const destinations: Partial<Record<'success' | 'failure', URL>> = {};
  for (const status of ['success', 'failure'] as const) {
    const url = new URL(handoff.searchParams.get(status + 'url')!);
    assert.equal(url.origin, contract.waiting.origin);
    assert.equal(url.pathname, contract.waiting.path);
    assert.deepEqual([...url.searchParams.keys()], contract.resumeQueryFields);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      relyingParty: auth.clientId, sessionDataKey: request, status, ui_locales: language,
    });
    destinations[status] = url;
  }
  const simulatorLink = html.match(/href="([^"]*\/_simulator\/native-approval\?[^"]+)"/)?.[1];
  assert.ok(simulatorLink);
  const decision = new URL(simulatorLink, waiting);
  assert.match(await (await harness.send(decision)).text(), /Simulate the UAE PASS app/);
  assert.ok(destinations.success && destinations.failure);
  return { request, pageCookie, decision, success: destinations.success, failure: destinations.failure };
}

function submitNativeDecision(harness: Harness, handoff: NativeHandoff, decision: 'approve' | 'decline') {
  return harness.send(handoff.decision, {
    method: 'POST', body: new URLSearchParams({ request: handoff.request, persona: 'sop3', decision }),
  });
}

async function nativeResumeForm(harness: Harness, resume: URL, pageCookie?: string) {
  const contract = staging.nativeAuthentication;
  const response = await harness.send(resume, pageCookie ? { headers: { Cookie: pageCookie } } : undefined);
  assert.equal(response.status, contract.resumeStatus);
  assert.match(response.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  for (const [name, value] of Object.entries(contract.arabicPkce.resumeHeaders)) assert.equal(response.headers.get(name), value);
  const html = await response.text();
  assert.match(html, /<form id="waitForAuthnForm" method="post" action="\/commonauth">/);
  assert.match(html, /document\.getElementById\('waitForAuthnForm'\)\.submit\(\)/);
  assert.match(response.headers.get('content-security-policy') ?? '', /script-src 'sha256-[^']+'/);
  const fields = new URLSearchParams();
  for (const [, name, value] of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    fields.append(name!, value!);
  }
  assert.deepEqual([...fields.keys()], contract.commonAuth.formFields);
  assert.equal(fields.get('sessionDataKey'), resume.searchParams.get('sessionDataKey'));
  assert.equal(fields.get('waitForAuthnForm'), 'waitForAuthnForm');
  assert.equal(fields.get('tocommonauth'), 'true');
  assert.equal(fields.get('cancelOnSp'), '');
  assert.equal(fields.get('username'), '');
  assert.deepEqual(fields.getAll('iid'), contract.commonAuth.iidValues);
  assert.match(fields.get('javax.faces.ViewState') ?? '', /^-?\d+:-?\d+$/);
  return fields;
}

function submitNativeResume(harness: Harness, fields: URLSearchParams) {
  const contract = staging.nativeAuthentication;
  return harness.send(new URL(contract.commonAuth.path, contract.waiting.origin), {
    method: contract.commonAuth.method, body: fields,
  });
}

test('native sign-in requires app approval and reuses its session until logout', async () => {
  const harness = setup();
  const handoff = await openNativeHandoff(harness, 'en');
  assert.equal((await harness.send(handoff.success)).status, 400);
  assert.equal((await submitAuthentication(harness, {
    sessionDataKey: handoff.request, username: 'sop3', 'basicPasswordForm-submitButton': 'Login',
  })).status, 400);

  const accepted = await submitNativeDecision(harness, handoff, 'approve');
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get('location'), handoff.success.href);
  assert.equal((await submitNativeDecision(harness, handoff, 'approve')).status, 400);
  assert.equal((await harness.send(handoff.failure)).status, 400);
  const altered = new URL(handoff.success);
  altered.searchParams.set('relyingParty', 'unregistered-client');
  assert.equal((await harness.send(altered)).status, 400);
  assert.equal((await submitNativeResume(harness, new URLSearchParams({ sessionDataKey: handoff.request }))).status, 400);

  const browser = staging.browserAuthentication;
  const native = staging.nativeAuthentication;
  const identityOrigin = native.waiting.origin;
  const form = await nativeResumeForm(harness, handoff.success);
  assert.equal(form.get('cancel'), native.commonAuth.approve.cancel);
  form.append('sessionDataKey', 'unrelated-request');
  assert.equal((await submitNativeResume(harness, form)).status, 400);
  form.delete('sessionDataKey', 'unrelated-request');
  harness.advance(native.lateApproval.seconds * 1000 - 1);
  const resume = redirectTo(await submitNativeResume(harness, form), native.commonAuth.approve, identityOrigin);
  assert.equal(resume.searchParams.get('sessionDataKey'), handoff.request);
  assert.equal((await harness.send(handoff.success)).status, 400);
  assert.equal((await submitNativeResume(harness, form)).status, 400);
  const response = await harness.send(resume);
  const callback = redirectTo(response, browser.success, appOrigin);
  assert.equal(callback.origin + callback.pathname, auth.redirectUri);
  assert.equal(callback.searchParams.get('state'), 'native-test-state');
  const info = await harness.client.exchange(callback.searchParams.get('code')!);
  assert.equal(info.uuid, personas.sop3.profile.uuid);
  const wire = staging.identityAuthorizationResumeErrors;
  const replayResponse = await harness.send(resume);
  const replay = redirectTo(replayResponse, { status: 302, path: browser.authorizationErrors.oauthError.path }, identityOrigin);
  assert.deepEqual([...replay.searchParams.keys()], wire.replayedQueryOrder);
  assert.equal(replay.searchParams.get('oauthErrorCode'), wire.clientOmitted.code);
  assert.equal(replay.searchParams.get('oauthErrorMsg'), wire.clientOmitted.description);
  assert.equal(replay.searchParams.get('application'), browser.entryContext.application);
  assert.match(replay.searchParams.get('crId') ?? '', uuid);
  assert.deepEqual([...replayResponse.headers.keys()], ['location']);
  assert.equal(await replayResponse.text(), '');

  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  const next = harness.client.authorize('reused-session-state');
  next.searchParams.set('acr_values', native.acrValues);
  const nextEntry = redirectTo(await harness.send(next), browser.entry, identityOrigin);
  const reused = redirectTo(await harness.send(nextEntry, { headers: { Cookie: cookie } }), native.sso, appOrigin);
  assert.equal(reused.searchParams.get('state'), 'reused-session-state');
  assert.notEqual(reused.searchParams.get('code'), callback.searchParams.get('code'));
  assert.equal((await harness.client.exchange(reused.searchParams.get('code')!)).uuid, info.uuid);

  const logout = harness.client.logout();
  logout.searchParams.set('state', 'native-logout-state');
  const logoutWire = staging.browserLogout;
  const clearSession = redirectTo(await harness.send(logout), logoutWire.identityLogout, identityOrigin);
  const cleared = await harness.send(clearSession, { headers: { Cookie: cookie } });
  assert.ok(cleared.headers.getSetCookie().includes(
    'commonAuthId=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Path=/; Secure; HttpOnly; SameSite=None',
  ));
  const terminal = redirectTo(cleared, logoutWire.signingLogout, logout.origin);
  assert.equal(terminal.searchParams.get('state'), 'native-logout-state');
  const returned = redirectTo(await harness.send(terminal), logoutWire.return, appOrigin);
  assert.equal(returned.href, auth.logoutRedirectUri);

  next.searchParams.set('state', 'after-native-logout');
  const freshEntry = redirectTo(await harness.send(next), browser.entry, identityOrigin);
  const freshWaiting = redirectTo(await harness.send(freshEntry, { headers: { Cookie: cookie } }),
    { status: 302, path: native.waiting.path }, identityOrigin);
  assert.equal(freshWaiting.searchParams.get('state'), 'after-native-logout');
  const freshContext = freshWaiting.searchParams.get('sessionDataKey');
  assert.match(freshContext ?? '', uuid);
  assert.notEqual(freshContext, handoff.request);
  assert.ok((await (await harness.send(freshWaiting)).text()).includes(`href="${native.handoffLinkPrefix}/`));
});

test('installed Android OpenID exchange matches the staged claims and subject across APIs', async () => {
  const harness = setup();
  const contract = staging.nativeAuthentication;
  const oidc = contract.openId;
  const handoff = await openNativeHandoff(harness, 'en', oidc.scope);
  assert.equal((await submitNativeDecision(harness, handoff, 'approve')).status, 303);
  const resume = redirectTo(await submitNativeResume(harness, await nativeResumeForm(harness, handoff.success)),
    contract.commonAuth.approve, contract.waiting.origin);
  const callback = redirectTo(await harness.send(resume), { status: 302 }, appOrigin);
  assert.equal(callback.searchParams.get('state'), 'native-test-state');
  const code = callback.searchParams.get('code');
  assert.ok(code);
  const profile = await harness.client.exchange(code);
  const exchange = exchangeAt(harness, 0).response;
  assert.equal(exchange.status, 200);
  const token = await exchange.json() as { access_token: string; scope: string; id_token: string };
  assert.deepEqual(Object.keys(token), oidc.exchangeKeys);
  assert.equal(token.scope, oidc.scope);
  const [, payload] = token.id_token.split('.');
  assert.ok(payload);
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.deepEqual(Object.keys(claims).sort(), oidc.claimKeys);
  assert.equal(claims.acr, oidc.acr);
  assert.deepEqual(claims.amr, oidc.amr);
  assert.equal(claims.exp - claims.iat, oidc.lifetimeSeconds);
  assert.equal(claims.nbf, claims.iat);
  assert.equal(claims.aud, auth.clientId);
  assert.equal(claims.iss, staging.authenticationIntrospection.claims.issuer);
  const introspection = await harness.send('/idshub/introspect', {
    method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
    body: new URLSearchParams({ token: token.access_token }),
  });
  const active = await assertResponse(introspection, staging.authenticationIntrospection.active);
  assert.equal(active.active, true);
  assert.equal(claims.sub, profile.sub);
  assert.equal(claims.sub, active.sub);
  assert.equal(profile.userType, 'SOP3');
});

test('Arabic Android PKCE exchanges query, fragment and form callbacks for matching signed ID tokens', async () => {
  const contract = staging.nativeAuthentication;
  const { openId, arabicPkce } = contract;
  const verifier = 'synthetic-native-verifier-123456789012345678901234567890';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const nonce = 'native-synthetic-nonce';
  for (const [mode, expected, responseType, omittedExchangeClaims] of [
    ['query', arabicPkce.queryCallbackKeys], ['fragment', arabicPkce.fragmentCallbackKeys], ['form_post', arabicPkce.formCallbackKeys],
    ['form_post', arabicPkce.hybridFormCallbackKeys, 'code id_token', arabicPkce.hybridFormExchangeOmittedClaims],
    ['fragment', staging.browserAuthentication.openIdResponseTypes.codeAndIdToken, 'code id_token', arabicPkce.hybridFragmentExchangeOmittedClaims],
  ] as const) {
    const harness = setup();
    const handoff = await openNativeHandoff(harness, 'ar', openId.scope, {
      response_mode: mode, code_challenge: challenge, code_challenge_method: 'S256', nonce,
      ...(responseType && { response_type: responseType }),
    });
    assert.equal((await submitNativeDecision(harness, handoff, 'approve')).status, 303);
    const form = await nativeResumeForm(harness, handoff.success, handoff.pageCookie);
    const resumeResponse = await submitNativeResume(harness, form);
    assert.equal(resumeResponse.headers.get('Cache-Control'), null);
    const cookies = resumeResponse.headers.getSetCookie();
    assert.equal(cookies.length, 4);
    assert.match(cookies[0] ?? '', /^idn=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Secure; SameSite=Strict$/);
    assertPassiveRequestCookies(resumeResponse, handoff.request);
    assert.match(cookies[3] ?? '', /^commonAuthId=[^;]+; Path=\/; Secure; HttpOnly; SameSite=None$/);
    const resume = redirectTo(resumeResponse, contract.commonAuth.approve, contract.waiting.origin);
    const callback = await harness.send(resume);
    if (mode === 'query' || responseType) {
      assert.ok(callback.headers.getSetCookie().some(cookie => /^opbs=[^;]+; Path=\/; Secure; SameSite=None$/.test(cookie)));
    }
    let fields: URLSearchParams;
    if (mode === 'form_post') {
      assert.equal(callback.status, 200);
      for (const [name, value] of Object.entries(arabicPkce.formCallbackHeaders)) assert.equal(callback.headers.get(name), value);
      const markup = await callback.text();
      assert.ok(markup.includes(`method="post" action="${auth.redirectUri}"`));
      fields = new URLSearchParams([...markup.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
        .map(([, key, value]): [string, string] => [key!, value!]));
    } else {
      const target = redirectTo(callback, { status: 302 }, appOrigin);
      assert.equal(target.origin + target.pathname, auth.redirectUri);
      assert.equal(mode === 'query' ? target.hash : target.search, '');
      fields = mode === 'query' ? target.searchParams : new URLSearchParams(target.hash.slice(1));
    }
    assert.deepEqual([...fields.keys()], expected);
    assert.equal(fields.get('state'), 'native-test-state');
    assert.match(fields.get('session_state') ?? '', /^[a-f0-9]{64}\.[A-Za-z0-9_-]{22}$/);
    const code = fields.get('code');
    assert.ok(code);
    const exchange = await harness.send('/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri, code_verifier: verifier }),
    });
    assert.equal(exchange.status, 200);
    const tokens = await exchange.json() as { id_token: string; access_token: string };
    const [header = '', payload = '', signature = ''] = tokens.id_token.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const { kid, alg } = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    assert.equal(alg, 'RS256');
    const keySet = await harness.send(new URL('/oauth2/jwks', contract.waiting.origin));
    const { keys } = await keySet.json() as { keys: Array<JsonWebKey & { kid: string }> };
    const key = keys.find((entry) => entry.kid === kid);
    assert.ok(key);
    const publicKey = createPublicKey({ key, format: 'jwk' });
    assert.equal(verify('sha256', Buffer.from(`${header}.${payload}`), publicKey,
      Buffer.from(signature, 'base64url')), true);
    assert.equal(claims.nonce, nonce);
    assert.equal(claims.acr, openId.acr);
    assert.deepEqual(claims.amr, openId.amr);
    const claimKeys = [...openId.claimKeys, 'nonce'];
    const exchangeKeys = claimKeys.filter(name => !omittedExchangeClaims?.includes(name));
    assert.deepEqual(Object.keys(claims).sort(), exchangeKeys.sort());
    const userInfo = await harness.send('/idshub/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    const profile = await assertResponse(userInfo, staging.residentSop3UserInfo);
    assert.equal(claims.sub, profile.sub);
    if (responseType) {
      const frontToken = fields.get('id_token');
      assert.ok(frontToken);
      const [frontHeader = '', frontPayload = '', frontSignature = ''] = frontToken.split('.');
      assert.equal(verify('sha256', Buffer.from(`${frontHeader}.${frontPayload}`), publicKey,
        Buffer.from(frontSignature, 'base64url')), true);
      const front = JSON.parse(Buffer.from(frontPayload, 'base64url').toString('utf8'));
      assert.deepEqual(Object.keys(front).sort(), claimKeys.filter(name => name !== 'at_hash' && name !== 'nbf').sort());
      for (const claim of ['acr', 'aud', 'iss', 'nonce', 'sub']) assert.equal(front[claim], claims[claim]);
      const codeHash = createHash('sha256').update(code).digest().subarray(0, 16).toString('base64url');
      assert.equal(front.c_hash, codeHash);
      assert.equal(claims.c_hash, codeHash);

      const cookie = callback.headers.get('Set-Cookie')?.split(';')[0];
      assert.ok(cookie);
      const logout = new URL('/oidc/logout', contract.waiting.origin);
      logout.search = new URLSearchParams({
        client_id: auth.clientId, id_token_hint: tokens.id_token, post_logout_redirect_uri: auth.logoutRedirectUri, state: 'native-hybrid-logout',
      }).toString();
      const signedOut = await harness.send(logout, { headers: { Cookie: cookie } });
      const target = redirectTo(signedOut, { status: 302 }, appOrigin);
      assert.equal(target.origin + target.pathname, auth.logoutRedirectUri);
      assert.deepEqual([...target.searchParams.keys()], ['state', 'sp', 'crId', 'tenantDomain']);
      assert.equal(target.searchParams.get('state'), 'native-hybrid-logout');
      assert.ok(signedOut.headers.getSetCookie().some(value => value.startsWith('commonAuthId=; Max-Age=0;')));
    }
  }
});

test('Android hybrid exchanges distinguish the claims sent in the callback and code exchange', async () => {
  const harness = setup();
  const native = staging.nativeAuthentication;
  const responseTypes = staging.browserAuthentication.openIdResponseTypes;
  const verifier = 'synthetic-native-hybrid-verifier-1234567890123456789012';
  const nonce = 'native-hybrid-response-nonce';
  const pkce = { code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
  const handoff = await openNativeHandoff(harness, 'ar', native.openId.scope, {
    response_type: 'code id_token token', response_mode: 'form_post', nonce, ...pkce,
  });
  assert.equal((await submitNativeDecision(harness, handoff, 'approve')).status, 303);
  const form = await nativeResumeForm(harness, handoff.success);
  const resume = redirectTo(await submitNativeResume(harness, form), native.commonAuth.approve, native.waiting.origin);
  const fresh = await harness.send(resume);
  const cookie = fresh.headers.get('Set-Cookie')?.split(';')[0];
  assert.ok(cookie);

  async function checkCallback(response: Response, formPost: boolean, expectedKeys: readonly string[], state: string) {
    let fields: URLSearchParams;
    if (formPost) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Content-Type'), 'text/html');
      assert.equal(response.headers.get('Vary'), 'accept-encoding');
      const markup = await response.text();
      assert.ok(markup.includes(`method="post" action="${auth.redirectUri}"`));
      fields = new URLSearchParams([...markup.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
        .map(([, key, value]): [string, string] => [key!, value!]));
    } else {
      const callback = redirectTo(response, { status: 302 }, appOrigin);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(callback.search, '');
      fields = new URLSearchParams(callback.hash.slice(1));
    }
    assert.deepEqual([...fields.keys()], expectedKeys);
    assert.equal(fields.get('state'), state);
    const code = fields.get('code');
    assert.ok(code);
    const exchange = await harness.send('/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri, code_verifier: verifier }),
    });
    assert.equal(exchange.status, 200);
    const tokens = await exchange.json() as { id_token: string; access_token: string };
    const decode = (jwt: string): Record<string, unknown> => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString('utf8'));
    const back = decode(tokens.id_token);
    const frontToken = fields.get('id_token');
    const backKeys = [...native.openId.claimKeys, 'nonce'].filter(name => name !== 'sid' || !frontToken);
    assert.deepEqual(Object.keys(back).sort(), backKeys.sort());
    assert.equal(back.acr, native.openId.acr);
    assert.equal(back.nonce, nonce);
    if (frontToken) {
      const front = decode(frontToken);
      assert.equal(typeof front.sid, 'string');
      assert.equal(typeof front.isk, 'string');
      assert.equal(front.sub, back.sub);
      assert.equal(front.nonce, nonce);
    }
    if (fields.has('access_token')) assert.equal(fields.get('access_token'), tokens.access_token);
  }

  await checkCallback(fresh, true, responseTypes.codeAndBothTokensForm, 'native-test-state');
  for (const [responseType, responseMode, keys] of [
    ['code id_token', 'fragment', responseTypes.codeAndIdToken],
    ['code id_token', 'query', responseTypes.codeAndIdToken],
    ['code id_token', 'form_post', native.arabicPkce.hybridFormCallbackKeys],
    ['code id_token token', 'fragment', responseTypes.codeAndBothTokens],
    ['code token', 'form_post', native.arabicPkce.codeAndAccessTokenFormKeys],
    ['code token', 'fragment', responseTypes.codeAndAccessToken],
  ] as const) {
    const state = `native-${responseType}-${responseMode}`;
    const start = harness.client.authorize(state);
    const fields = {
      acr_values: native.acrValues, ui_locales: 'ar', scope: native.openId.scope,
      response_type: responseType, response_mode: responseMode, nonce, ...pkce,
    };
    for (const [name, value] of Object.entries(fields)) start.searchParams.set(name, value);
    const entry = redirectTo(await harness.send(start), staging.browserAuthentication.entry, native.waiting.origin);
    await checkCallback(await harness.send(entry, { headers: { Cookie: cookie } }), responseMode === 'form_post', keys, state);
  }
});

for (const [responseMode, decision] of [['query', 'approve'], ['form_post', 'deny']] as const) {
  test(`Arabic native explicit consent returns the staged ${decision} outcome through ${responseMode}`, async () => {
    const harness = setup();
    const native = staging.nativeAuthentication;
    const consent = staging.browserAuthentication.openIdConsent;
    const verifier = 'synthetic-native-consent-verifier-12345678901234567890';
    const nonce = 'native-consent-nonce';
    const handoff = await openNativeHandoff(harness, 'ar', native.openId.scope, {
      prompt: 'consent', nonce, response_mode: responseMode,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    });
    assert.equal((await submitNativeDecision(harness, handoff, 'approve')).status, 303);
    const nativeForm = await nativeResumeForm(harness, handoff.success);
    const resumed = redirectTo(await submitNativeResume(harness, nativeForm), native.commonAuth.approve, native.waiting.origin);
    const afterApp = await harness.send(resumed);
    const target = redirectTo(afterApp, { status: 302, path: consent.path }, native.waiting.origin);
    assert.deepEqual([...target.searchParams.keys()], consent.queryFields);
    const original = new URLSearchParams(target.searchParams.get('spQueryParams') ?? '');
    assert.equal(original.get('ui_locales'), 'ar');
    assert.equal(original.get('nonce'), nonce);
    assert.equal(original.get('acr_values'), native.acrValues);
    const cookie = afterApp.headers.getSetCookie()[0]?.split(';')[0];
    assert.ok(cookie);
    const page = await harness.send(target, { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html lang="en-US">/);
    const sessionDataKeyConsent = target.searchParams.get('sessionDataKeyConsent');
    assert.ok(sessionDataKeyConsent);
    const submitted = await harness.send(new URL(consent.formPath, native.waiting.origin), {
      method: 'POST', headers: { Cookie: cookie },
      body: new URLSearchParams({ user_claims_consent: 'true', sessionDataKeyConsent, consent: decision }),
    });
    if (decision === 'deny') {
      assert.equal(submitted.status, 200);
      assert.equal(submitted.headers.get('Content-Type'), 'text/html');
      assert.equal(submitted.headers.get('Vary'), 'accept-encoding');
      const form = await submitted.text();
      assert.ok(form.includes(`method="post" action="${auth.redirectUri}"`));
      const fields = new URLSearchParams([...form.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
        .map(([, name, value]): [string, string] => [name!, value!]));
      assert.deepEqual([...fields.keys()], consent.denyFormPostFields);
      assert.equal(fields.get('state'), 'native-test-state');
      assert.match(fields.get('session_state') ?? '', /^[a-f0-9]{64}\.[A-Za-z0-9_-]{22}$/);
      for (const [name, value] of Object.entries(consent.denied)) assert.equal(fields.get(name), value);
      return;
    }
    const callback = redirectTo(submitted, { status: 302 }, appOrigin);
    assert.deepEqual([...callback.searchParams.keys()], native.arabicPkce.queryCallbackKeys);
    assert.equal(callback.searchParams.get('state'), 'native-test-state');
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const exchange = await harness.send('/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri, code_verifier: verifier }),
    });
    assert.equal(exchange.status, 200);
    const { id_token: idToken } = await exchange.json() as { id_token: string };
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, string>;
    assert.equal(claims.acr, native.openId.acr);
    assert.equal(claims.nonce, nonce);
  });
}

test('declining the Arabic native app handoff produces a cancellation without a grant', async () => {
  const harness = setup();
  const handoff = await openNativeHandoff(harness, 'ar');
  assert.equal((await harness.send(handoff.failure)).status, 400);
  const declined = await submitNativeDecision(harness, handoff, 'decline');
  assert.equal(declined.status, 303);
  assert.equal(declined.headers.get('location'), handoff.failure.href);
  assert.equal((await harness.send(handoff.success)).status, 400);
  const form = await nativeResumeForm(harness, handoff.failure, handoff.pageCookie);
  const decline = staging.nativeAuthentication.commonAuth.decline;
  assert.equal(form.get('cancel'), decline.cancel);
  const response = await submitNativeResume(harness, form);
  const callback = redirectTo(response, decline, appOrigin);
  assert.deepEqual([...callback.searchParams.keys()], decline.queryOrder);
  assert.equal(callback.searchParams.get('state'), 'native-test-state');
  assert.equal(callback.searchParams.get('error'), decline.error);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('Cache-Control'), null);
  const replayForm = await nativeResumeForm(harness, handoff.failure);
  assert.equal(replayForm.get('cancel'), '');
  const replay = redirectTo(await submitNativeResume(harness, replayForm), { status: 302, path: '/authenticationendpoint/retry.do' },
    staging.nativeAuthentication.waiting.origin);
  assert.equal(replay.searchParams.get('status'), 'authentication.context.null');
});

test('an Android decline with present state redirects through the query for fragment and form-post requests', async () => {
  const harness = setup();
  const contract = staging.nativeAuthentication;
  const decline = contract.commonAuth.decline;
  for (const [state, mode] of [['native-state', 'form_post'], ['native-state', 'fragment'], ['', 'form_post']]) {
    const handoff = await openNativeHandoff(harness, 'ar', contract.openId.scope, { state, response_mode: mode });
    assert.equal((await submitNativeDecision(harness, handoff, 'decline')).status, 303);
    const response = await submitNativeResume(harness, await nativeResumeForm(harness, handoff.failure));
    const callback = redirectTo(response, decline, appOrigin);
    assert.deepEqual([...callback.searchParams.keys()], decline.queryOrder);
    assert.equal(callback.hash, '');
    assert.equal(callback.searchParams.get('state'), state);
    assert.equal(callback.searchParams.get('error'), decline.error);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('Cache-Control'), null);
  }
});

test('an Android decline without state follows the identity resume and returns the mobile cancellation error', async () => {
  const harness = setup();
  const contract = staging.nativeAuthentication;
  const { withoutState } = staging.browserAuthentication.browserCancellation;
  const description = contract.commonAuth.decline.withoutStateDescription;
  for (const [mode, responseType] of [['form_post'], ['fragment'], ['fragment', 'code id_token']] as const) {
    const handoff = await openNativeHandoff(harness, 'ar', contract.openId.scope, {
      state: undefined, response_mode: mode, ...(responseType && { response_type: responseType, nonce: 'native-hybrid-cancel-nonce' }),
    });
    assert.equal((await submitNativeDecision(harness, handoff, 'decline')).status, 303);
    const response = await submitNativeResume(harness, await nativeResumeForm(harness, handoff.failure));
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(response.headers.get('cache-control'), null);
    const resume = redirectTo(response, contract.commonAuth.approve, contract.waiting.origin);
    assert.equal(resume.searchParams.get('sessionDataKey'), handoff.request);
    const result = await harness.send(resume);
    assert.equal(result.headers.get('Set-Cookie'), null);
    assert.equal(result.headers.get('cache-control'), null);
    if (mode === 'form_post') {
      assert.equal(result.status, withoutState.form.status);
      for (const [header, value] of Object.entries(withoutState.form.headers)) assert.equal(result.headers.get(header), value);
      assert.equal(result.headers.get('Location'), null);
      const form = await result.text();
      assert.ok(form.includes(`method="post" action="${auth.redirectUri}"`));
      assert.deepEqual([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
        .map(([, name, value]) => [name, value]), [['error', withoutState.error], ['error_description', description]]);
    } else {
      const callback = redirectTo(result, { status: contract.commonAuth.decline.status }, appOrigin);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(responseType ? callback.search : callback.hash, '');
      const fields = responseType ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
      assert.deepEqual([...fields.keys()], withoutState.queryOrder);
      assert.deepEqual(Object.fromEntries(fields), {
        error_description: description, error: withoutState.error, error_uri: auth.redirectUri,
      });
    }
  }
});

test('a retry page without an issued error context renders the generic staging error after Android handoff', async () => {
  const harness = setup();
  const handoff = await openNativeHandoff(harness, 'ar');
  const contract = staging.nativeAuthentication;
  const retry = new URL(contract.lateApproval.path, contract.waiting.origin);
  const query = new URLSearchParams([
    ['errorKey', 'synthetic-unissued-key'], ['authFlowId', handoff.request],
    ['sp', staging.browserAuthentication.entryContext.application], ['tenantDomain', 'carbon.super'], ['authFlowId', handoff.request],
  ]);

  for (const errorKey of ['synthetic-unissued-key', '', null]) {
    if (errorKey === null) query.delete('errorKey');
    else query.set('errorKey', errorKey);
    retry.search = query.toString();
    const page = await harness.send(retry, { headers: { Cookie: handoff.pageCookie } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('Content-Type'), 'text/html;charset=UTF-8');
    assert.equal(page.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
    assert.equal(page.headers.get('Vary'), null);
    assert.equal(page.headers.get('Location'), null);
    const replacement = page.headers.getSetCookie()[0]?.split(';', 1)[0];
    assert.ok(replacement);
    assert.notEqual(replacement, handoff.pageCookie);
    const html = await page.text();
    assert.match(html, /<html lang="en">/);
    assert.match(html, /Looks like something went wrong at our end\./);
    assert.doesNotMatch(html, /<form\b/);

    const head = await harness.send(retry, { method: 'HEAD', headers: { Cookie: replacement } });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('Content-Type'), 'text/html;charset=UTF-8');
    assert.equal(head.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
    assert.deepEqual(head.headers.getSetCookie(), []);
    assert.equal(await head.text(), '');
  }
});

test('a native approval that returns after the deadline reaches retry without issuing a code', async () => {
  const harness = setup();
  const handoff = await openNativeHandoff(harness, 'ar');
  const contract = staging.nativeAuthentication;
  const late = contract.lateApproval;
  harness.advance(late.seconds * 1000 - 1);
  const accepted = await submitNativeDecision(harness, handoff, 'approve');
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get('location'), handoff.success.href);
  harness.advance(1);
  assert.equal(handoff.success.searchParams.get('status'), late.resumeStatus);
  const form = await nativeResumeForm(harness, handoff.success, handoff.pageCookie);
  assert.equal(form.get('cancel'), '');
  const response = await submitNativeResume(harness, form);
  const retry = redirectTo(response, late, contract.waiting.origin);
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('Cache-Control'), null);
  assert.equal(response.headers.get('Content-Type'), null);
  assert.deepEqual([...retry.searchParams.keys()], late.queryOrder);
  assert.deepEqual(retry.searchParams.getAll('authFlowId'), [handoff.request, handoff.request]);
  assert.match(retry.searchParams.get('errorKey') ?? '', uuid);
  const repeated = await submitNativeResume(harness, form);
  assert.equal(repeated.headers.get('Location'), retry.href);
  assert.equal(repeated.headers.get('Cache-Control'), null);
  const retryPage = await harness.send(retry, { headers: { Cookie: handoff.pageCookie } });
  assert.equal(retryPage.status, late.retryStatus);
  for (const [name, value] of Object.entries(late.retryHeaders)) assert.equal(retryPage.headers.get(name), value);
  assert.equal(retryPage.headers.get('Vary'), null);
  assert.match(retryPage.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  const retryMarkup = await retryPage.text();
  assert.match(retryMarkup, /<html lang="en">/);
  assert.ok(retryMarkup.includes('<h1>Looks like something went wrong at our end.</h1>'));
  assert.doesNotMatch(retryMarkup, /<(?:form|details)\b/);

  await assertExpiredAuthorizationResume(harness, handoff.request);
});

test('the simulated installed app rejects new decisions at the five-minute deadline', async () => {
  const harness = setup();
  const handoff = await openNativeHandoff(harness, 'en');
  harness.advance(300_000);

  assert.equal((await harness.send(handoff.decision)).status, 400);
  assert.equal((await submitNativeDecision(harness, handoff, 'approve')).status, 400);
  assert.equal((await submitNativeDecision(harness, handoff, 'decline')).status, 400);
});

test('native app approval cannot resume after the authorization context is discarded', async () => {
  const harness = setup();
  const handoff = await openNativeHandoff(harness, 'en');
  assert.equal((await submitNativeDecision(harness, handoff, 'approve')).status, 303);
  harness.advance(10 * 60 * 1000);
  const response = await harness.send(handoff.success);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('location'), null);
  const form = await nativeResumeForm(harness, handoff.success);
  const replay = redirectTo(await submitNativeResume(harness, form), { status: 302, path: '/authenticationendpoint/retry.do' },
    staging.nativeAuthentication.waiting.origin);
  assert.equal(replay.searchParams.get('status'), 'authentication.context.null');
});

test('a native return with a synthetic unissued context renders the staged form without issuing a grant', async () => {
  const harness = setup();
  const contract = staging.nativeAuthentication;
  const fixture = '00000000-0000-4000-a000-000000000000';
  for (const status of ['success', 'failure', 'unknown']) {
    const target = new URL(contract.waiting.path, contract.waiting.origin);
    target.search = new URLSearchParams({ status, sessionDataKey: fixture, relyingParty: auth.clientId, ui_locales: 'en' }).toString();
    const fields = await nativeResumeForm(harness, target);
    assert.equal(fields.get('cancel'), '');
    const response = await submitNativeResume(harness, fields);
    const retry = redirectTo(response, { status: 302, path: '/authenticationendpoint/retry.do' }, contract.waiting.origin);
    assert.equal(retry.searchParams.get('status'), 'authentication.context.null');
    assert.equal(retry.searchParams.has('code'), false);
  }
  const missing = new URL(contract.waiting.path + '?status=success', contract.waiting.origin);
  const response = await harness.send(missing);
  assert.equal(response.status, 500);
  const markup = await response.text();
  assert.match(markup, /<title>UAE PASS<\/title>/);
  assert.doesNotMatch(markup, /<form\b/);
});
