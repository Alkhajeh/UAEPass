import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { identityProviderOrigin, providerOrigin } from '../../src/index.js';
import { basicCredentials } from '../../src/shared/http.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../support/browser-auth.js';
import { assertPassiveRequestCookies, auth, authorize, exchangeAt, setup, signingBrowser, submitAuthentication, type TokenResponse } from '../support/contract.js';
import { staging } from '../support/fixtures.js';
import { generalProfileScope as scope, location, halfHash, sessionStatePattern, sessionStateSalt, browserStateFrom } from '../support/openid.js';

const discoveryPath = '/oauth2/token/.well-known/openid-configuration';

test('browser SSO can expire while the access token remains usable', async () => {
  const wire = staging.browserAuthentication.idleSso;
  const state = 'synthetic-idle-sso';
  const redirect = new URL(auth.redirectUri);

  async function passive(harness: ReturnType<typeof setup>, cookie: string, active: boolean) {
    const start = harness.client.authorize(state);
    start.searchParams.set('scope', scope);
    start.searchParams.set('prompt', 'none');
    const identity = location(await harness.send(start));
    const response = await harness.send(identity, { headers: { Cookie: cookie } });
    const callback = location(response);
    assert.equal(callback.origin + callback.pathname, redirect.origin + redirect.pathname);
    assert.equal(callback.searchParams.get('state'), state);
    assert.deepEqual([...callback.searchParams.keys()], active ? wire.activeCallbackQueryOrder : wire.inactiveCallbackQueryOrder);
    assert.equal(callback.searchParams.has('code'), active);
    assert.equal(callback.searchParams.get('error'), active ? null : wire.idleError);
    assert.equal(response.headers.getSetCookie().length, 2);
    assertPassiveRequestCookies(response);
    assert.equal(response.headers.get('Cache-Control'), null);
    assert.equal(await response.text(), '');
  }

  for (const remember of [false, true]) {
    const idle = setup();
    const { code, cookie } = await authorize(idle, 'sop3', [scope], remember);
    const expected = await idle.client.exchange(code);
    const { access_token } = await exchangeAt(idle, 0).response.json() as TokenResponse;
    await passive(idle, cookie, true);

    const headers = { Cookie: cookie };
    const pending = [];
    for (const openId of [false, true]) {
      const state = openId ? 'idle-openid-consent' : 'idle-oauth-consent';
      const request = new URL('/oauth2/authorize', identityProviderOrigin);
      request.search = idle.client.authorize(state).search;
      request.searchParams.set('scope', openId ? 'openid ' + scope : scope);
      request.searchParams.set('prompt', 'consent');
      const consent = location(await idle.send(request, { headers }));
      const id = consent.searchParams.get('sessionDataKeyConsent');
      assert.ok(id);
      pending.push({ consent, id, state, openId });
    }

    idle.advance(wire.observedInactiveSeconds * 1000);
    await passive(idle, cookie, false);

    const consentContract = staging.browserAuthentication.openIdConsent;
    for (const { consent, id, state, openId } of pending) {
      assert.equal((await idle.send(consent, { headers })).status, wire.pendingConsentAfterIdle.viewStatus);
      const denied = await idle.send(identityProviderOrigin + consentContract.formPath, {
        method: 'POST', headers, body: new URLSearchParams({
          sessionDataKeyConsent: id, consent: 'deny', ...(openId && { user_claims_consent: 'true' }),
        }),
      });
      assert.equal(denied.status, wire.pendingConsentAfterIdle.denyStatus);
      const callback = location(denied);
      if (openId) {
        assert.equal(callback.origin + callback.pathname, identityProviderOrigin + '/authenticationendpoint/oauth2_error.do');
        assert.equal(callback.searchParams.get('oauthErrorCode'), 'invalid_request');
      } else {
        assert.equal(callback.origin + callback.pathname, auth.redirectUri);
        assert.deepEqual(Object.fromEntries(callback.searchParams), { ...consentContract.denied, state });
      }
    }

    const userInfo = await idle.send('/idshub/userinfo', { headers: { Authorization: `Bearer ${access_token}` } });
    assert.equal(userInfo.status, wire.pendingConsentAfterIdle.bearerUserInfoStatus);
    assert.deepEqual(await userInfo.json(), expected);

    const reused = setup();
    const { cookie: activeCookie } = await authorize(reused, 'sop3', [scope], remember);
    const lifetimeMs = wire.simulatorIdleSeconds * 1000;
    reused.advance(wire.observedActiveSeconds * 1000);
    await passive(reused, activeCookie, true);
    reused.advance(wire.observedRefreshFollowupSeconds * 1000);
    await passive(reused, activeCookie, true);
    reused.advance(lifetimeMs - 1);
    await passive(reused, activeCookie, true);
    reused.advance(lifetimeMs);
    await passive(reused, activeCookie, false);
  }
});

test('active OAuth requests issue and clear a transient cookie until the app forces fresh sign-in', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const callbackPath = new URL(auth.redirectUri).pathname;
  for (const [prompt, destination, issuesCode] of [
    [null, callbackPath, true], ['none', callbackPath, true], ['select_account', callbackPath, true],
    [' none ', callbackPath, false], ['consent', '/authenticationendpoint/oauth2_authz.do', false],
    ['login', '/authenticationendpoint/login.do', false],
  ] as const) {
    const start = harness.client.authorize('synthetic-sso-cookie');
    start.searchParams.set('scope', scope);
    if (prompt !== null) start.searchParams.set('prompt', prompt);
    const entry = location(await harness.send(start));
    const response = await harness.send(entry, { headers: { Cookie: cookie } });
    const next = location(response);
    assert.equal(next.pathname, destination);
    assert.equal(next.searchParams.has('code'), issuesCode);
    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, prompt === 'login' ? 0 : 2);
    if (prompt !== 'login') assertPassiveRequestCookies(response);
  }
});

test('the discovery-advertised restricted routes return the observed public sandbox denial', async () => {
  const harness = setup();
  const discovery = await harness.send(identityProviderOrigin + discoveryPath);
  const metadata = await discovery.json() as Record<string, string>;
  const authorization = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const paths = [
    ['check_session_iframe', undefined],
    ['device_authorization_endpoint', { headers: authorization }],
    ['device_authorization_endpoint', { method: 'POST', body: new URLSearchParams() }],
    ['revocation_endpoint', { method: 'POST', headers: authorization, body: new URLSearchParams() }],
    ['registration_endpoint', { headers: authorization }],
    ['registration_endpoint', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }],
  ] as const;

  for (const [key, options] of paths) {
    const endpoint = metadata[key];
    assert.ok(endpoint);
    const response = await harness.send(endpoint, options);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Content-Type'), 'text/html');
    for (const header of ['Allow', 'WWW-Authenticate', 'Location', 'Cache-Control', 'Set-Cookie']) {
      assert.equal(response.headers.get(header), null);
    }
    const page = await response.text();
    assert.match(page, /<title>Access Denied<\/title>/);
    assert.doesNotMatch(page, /<(?:form|script)\b/i);
  }

  const { code, cookie } = await authorize(harness, 'sop3', ['openid', scope, 'urn:synthetic:revocation']);
  const issued = await harness.send(providerOrigin + '/idshub/token', {
    method: 'POST', headers: authorization, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
  });
  assert.equal(issued.status, 200);
  const { access_token: accessToken } = await issued.json() as { access_token: string };
  const activeToken = async () => {
    const response = await harness.send(providerOrigin + '/idshub/introspect', {
      method: 'POST', headers: authorization, body: new URLSearchParams({ token: accessToken }),
    });
    assert.equal(response.status, 200);
    return (await response.json() as { active: boolean }).active;
  };
  assert.equal(await activeToken(), true);
  const session = new URL(metadata.check_session_iframe!);
  session.searchParams.set('client_id', auth.clientId);
  const iframe = await harness.send(session, { headers: { Cookie: cookie, Origin: new URL(auth.redirectUri).origin, Referer: auth.redirectUri } });
  const revocation = await harness.send(metadata.revocation_endpoint!, {
    method: 'POST', headers: authorization, body: new URLSearchParams({ token: accessToken, token_type_hint: 'access_token' }),
  });
  for (const response of [iframe, revocation]) {
    assert.equal(response.status, 403);
    assert.deepEqual([...response.headers], [['content-type', 'text/html']]);
    assert.match(await response.text(), /<title>Access Denied<\/title>/);
  }
  assert.equal(await activeToken(), true);
});

test('OpenID session state uses the browser cookie across tabs until standard logout', async () => {
  const harness = setup();
  const first = await authorize(harness, 'sop3', ['openid', scope]);
  const browserState = browserStateFrom(first.response);
  const opbs = `opbs=${browserState}`;
  const tabCookies = { headers: { Cookie: first.cookie + '; ' + opbs } };
  const firstSalt = sessionStateSalt(location(first.response).searchParams.get('session_state'), browserState);
  const getClaims = async (code: string) => {
    const response = await harness.send('/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(response.status, 200);
    const issued = await response.json() as { id_token: string; access_token: string };
    assert.equal(typeof issued.access_token, 'string');
    return JSON.parse(Buffer.from(issued.id_token.split('.')[1]!, 'base64url').toString()) as { sub: string; sid: string };
  };
  const originalClaims = await getClaims(first.code);
  assert.notEqual(originalClaims.sid, browserState);

  const originalState = 'other-tab';
  const start = harness.client.authorize(originalState);
  start.searchParams.set('prompt', 'none');
  start.searchParams.set('scope', 'openid ' + scope);
  const entry = location(await harness.send(start));
  const passive = await harness.send(entry, tabCookies);
  assert.equal(passive.headers.getSetCookie().length, 2);
  assertPassiveRequestCookies(passive);
  const otherTab = location(passive);
  assert.deepEqual([...otherTab.searchParams.keys()], ['code', 'session_state', 'state']);
  assert.equal(otherTab.searchParams.get('state'), originalState);
  assert.notEqual(sessionStateSalt(otherTab.searchParams.get('session_state'), browserState), firstSalt);
  const secondCode = otherTab.searchParams.get('code');
  assert.ok(secondCode);
  const otherClaims = await getClaims(secondCode);
  assert.equal(otherClaims.sub, originalClaims.sub);
  assert.equal(otherClaims.sid, originalClaims.sid);

  const assertLoginRequired = (response: Response) => {
    const callback = location(response);
    assert.deepEqual([...callback.searchParams.keys()], ['error_description', 'state', 'error']);
    assert.equal(callback.searchParams.get('state'), originalState);
    assert.equal(callback.searchParams.get('error'), 'login_required');
  };
  assertLoginRequired(await harness.send(entry));

  const logout = location(await harness.send(harness.client.logout()));
  assert.equal(logout.pathname, '/commonauth');
  const clearing = await harness.send(logout, tabCookies);
  assert.ok(clearing.headers.getSetCookie().some(value => value.startsWith('commonAuthId=; Max-Age=0;')));
  assert.equal(clearing.headers.getSetCookie().some(value => value.startsWith('opbs=')), false);
  const providerLogout = location(clearing);
  assert.equal(providerLogout.pathname, '/trustedx-authserver/digitalid-idp/logout');
  assert.equal(location(await harness.send(providerLogout)).href, auth.logoutRedirectUri);
  assertLoginRequired(await harness.send(entry, { headers: { Cookie: opbs } }));
});

test('OpenID publishes browser state for an existing OAuth session and replaces a cleared cookie', async () => {
  const harness = setup();
  const oauth = await authorize(harness, 'sop3', [scope]);
  assert.equal(oauth.response.headers.getSetCookie().some(value => value.startsWith('opbs=')), false);
  const target = new URL('/oauth2/authorize', identityProviderOrigin);
  target.search = harness.client.authorize('openid-state-upgrade').search;
  target.searchParams.set('scope', 'openid ' + scope);
  target.searchParams.set('prompt', 'none');

  const first = await harness.send(target, { headers: { Cookie: oauth.cookie } });
  assertPassiveRequestCookies(first);
  assert.equal(first.headers.getSetCookie().length, 3);
  assert.ok(first.headers.getSetCookie()[2]?.startsWith('opbs='));
  const before = browserStateFrom(first);
  const firstCallback = location(first);
  assert.deepEqual([...firstCallback.searchParams.keys()], ['code', 'session_state', 'state']);
  sessionStateSalt(firstCallback.searchParams.get('session_state'), before);

  const second = await harness.send(target, { headers: { Cookie: `${oauth.cookie}; opbs=${before}` } });
  assert.equal(second.headers.getSetCookie().length, 2);
  assertPassiveRequestCookies(second);
  const secondCallback = location(second);
  assert.deepEqual([...secondCallback.searchParams.keys()], ['code', 'session_state', 'state']);
  sessionStateSalt(secondCallback.searchParams.get('session_state'), before);

  const cleared = await harness.send(target, { headers: { Cookie: oauth.cookie } });
  const after = browserStateFrom(cleared);
  assert.notEqual(after, before);
  const callback = location(cleared);
  assert.deepEqual([...callback.searchParams.keys()], ['code', 'session_state', 'state']);
  sessionStateSalt(callback.searchParams.get('session_state'), after);
  assert.equal(callback.searchParams.get('state'), 'openid-state-upgrade');
});

test('OpenID nonce survives the authorization redirects without changing decoded OAuth state', async () => {
  const harness = setup();
  const state = 'synthetic + state/=';
  const nonce = 'synthetic / nonce=';
  const request = harness.client.authorize(state);
  request.searchParams.set('scope', scope + ' openid');
  request.searchParams.set('nonce', nonce);
  const identity = location(await harness.send(request));
  const login = location(await harness.send(identity));
  assert.equal(login.pathname, '/authenticationendpoint/login.do');
  assert.equal(login.searchParams.get('nonce'), nonce);
  assert.equal(login.searchParams.get('state'), state);
  request.searchParams.set('nonce', '');
  const emptyNonceEntry = location(await harness.send(request));
  assert.equal(location(await harness.send(emptyNonceEntry)).searchParams.get('nonce'), '');
});

test('active-session prompt variants return the staged callback without issuing a grant', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const headers = { Cookie: cookie };
  const contract = staging.browserAuthentication.promptWithoutGrant;
  const openIdScope = 'openid ' + scope;
  const modes = ['query', 'fragment', 'form_post'] as const;
  const mobile = staging.nativeAuthentication.acrValues;
  const cases = [
    ...contract.openIdPrompts.flatMap(prompt => modes.map(mode => [prompt, openIdScope, 'code', mode, mode] as const)),
    ...contract.oauthPrompts.flatMap(prompt => modes.map(mode => [prompt, scope, 'code', mode, mode] as const)),
    [' login ', openIdScope, 'code', 'query', 'query', mobile],
    [' login ', openIdScope, 'code', 'fragment', 'fragment', mobile],
    [' login ', openIdScope, 'code', 'form_post', 'form_post', mobile],
    [' login ', openIdScope, 'code', 'synthetic-mode', 'query'],
    [' login ', openIdScope, 'none', 'query', 'query'],
    [' login ', openIdScope, 'none', 'form_post', 'form_post'],
    [' login ', openIdScope, 'code id_token', 'query', 'fragment'],
    [' login ', openIdScope, 'code id_token', 'form_post', 'form_post'],
    [' login ', openIdScope, 'code token', 'query', 'fragment'],
    [' login ', openIdScope, 'id_token', 'fragment', 'fragment'],
    [' login ', openIdScope, 'token', 'fragment', 'fragment'],
    [' login ', openIdScope, 'device', 'query', 'form_post'],
    [' login ', openIdScope, 'device', 'form_post', 'form_post'],
  ] as const;
  for (const [prompt, requestedScope, type, mode, carrier, acr] of cases) {
    const start = harness.client.authorize('prompt-session-state');
    start.searchParams.set('prompt', prompt);
    start.searchParams.set('scope', requestedScope);
    start.searchParams.set('response_type', type);
    start.searchParams.set('response_mode', mode);
    if (type.includes('id_token')) start.searchParams.set('nonce', 'prompt-session-nonce');
    if (acr) start.searchParams.set('acr_values', acr);
    const identity = location(await harness.send(start));
    const response = await harness.send(identity, { headers });
    for (const [name, value] of Object.entries(contract.headers)) assert.equal(response.headers.get(name), value, name);
    if (carrier === 'form_post') {
      assert.equal(response.status, contract.serverError.status);
      assert.equal(response.headers.get('Content-Type'), contract.serverError.mediaType);
      assert.equal(response.headers.get('Location'), null);
      const html = await response.text();
      assert.ok(html.includes('<title>' + contract.serverError.titlePrefix));
      assert.doesNotMatch(html, /<form\b/i);
      continue;
    }
    assertPassiveRequestCookies(response);
    assert.equal(response.status, contract.redirectStatus);
    assert.equal(response.headers.get('Content-Type'), null);
    const returned = location(response);
    assert.equal(returned.origin + returned.pathname, auth.redirectUri);
    const fields = carrier === 'fragment' ? new URLSearchParams(returned.hash.slice(1)) : returned.searchParams;
    if (carrier === 'fragment') assert.equal(returned.search, '');
    else assert.equal(returned.hash, '');
    assert.deepEqual([...fields.keys()], requestedScope === openIdScope ? contract.openIdFields : contract.oauthFields);
    assert.equal(fields.get('state'), 'prompt-session-state');
    if (requestedScope === openIdScope) assert.match(fields.get('session_state') ?? '', sessionStatePattern);
  }

  for (const prompt of ['select_account', 'none', '  ']) {
    const start = harness.client.authorize('prompt-reuses-session');
    start.searchParams.set('prompt', prompt);
    start.searchParams.set('scope', openIdScope);
    const returned = location(await harness.send(location(await harness.send(start)), { headers }));
    assert.equal(returned.origin + returned.pathname, auth.redirectUri);
    assert.deepEqual([...returned.searchParams.keys()], ['code', 'session_state', 'state']);
    assert.ok(returned.searchParams.get('code'));
  }
});

test('PKCE authorization validates the challenge method and syntax before opening sign-in', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication.pkce;
  const proof = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM9012';
  for (const [challenge, method, error, description] of [
    [proof, undefined, 'invalid_request', contract.plainError],
    [proof, 'plain', 'invalid_request', contract.plainError],
    [proof, '', 'invalid_request', contract.unknownMethodError],
    [proof, 's256', 'invalid_request', contract.unknownMethodError],
    [proof, ' S256 ', 'invalid_request', contract.unknownMethodError],
    [proof, 'synthetic', 'invalid_request', contract.unknownMethodError],
    ['', 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['short', 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['a'.repeat(42) + ' ', 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['a'.repeat(44), 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['a'.repeat(128), 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['a'.repeat(43) + '=', 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['a'.repeat(43) + '\u00a0', 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['a'.repeat(43) + '\u2003', 'S256', 'invalid_request', contract.challengeSyntaxError],
    ['a'.repeat(42) + '🤝', 'S256', 'invalid_request', contract.challengeSyntaxError],
    [undefined, undefined, 'invalid_request_uri', 'Unable to build the OIDC Request Object from:request_uri'],
  ] as const) {
    const start = harness.client.authorize('pkce-state');
    if (challenge !== undefined) start.searchParams.set('code_challenge', challenge);
    if (method !== undefined) start.searchParams.set('code_challenge_method', method);
    if (error === 'invalid_request_uri') {
      start.searchParams.set('scope', 'openid');
      start.searchParams.set('request_uri', 'urn:example:synthetic');
    }
    const identity = location(await harness.send(start));
    const rejected = location(await harness.send(identity));
    assert.equal(rejected.origin + rejected.pathname, auth.redirectUri);
    assert.deepEqual(Object.fromEntries(rejected.searchParams), { error_description: description, state: 'pkce-state', error });
  }
});

test('authorization preserves the original challenge after the staging S256 length check', async () => {
  const harness = setup();
  const { entry, login } = staging.browserAuthentication;
  const proof = 'a'.repeat(43);
  const accepted = ['a'.repeat(42) + '.', 'a'.repeat(42) + '~',
    'a'.repeat(42) + '+', 'a'.repeat(42) + '/', 'a'.repeat(42) + '=', 'a'.repeat(42) + '?',
    'a'.repeat(42) + '文', 'a'.repeat(41) + '🤝', 'a'.repeat(21) + ' ' + 'a'.repeat(21),
    ' ' + proof, proof + ' ', ' ' + proof + ' ', proof + '\t', '\n' + proof, proof];
  const cases = [
    ...accepted.map(challenge => [challenge, 'S256'] as const),
    ...['S256', 'plain', 'unknown', ''].map(method => [undefined, method] as const),
  ];
  for (const [challenge, method] of cases) {
    const start = new URL(entry.path, entry.origin);
    start.search = harness.client.authorize('s256-boundary').search;
    start.searchParams.set('code_challenge_method', method);
    if (challenge !== undefined) start.searchParams.set('code_challenge', challenge);
    const opened = location(await harness.send(start));
    assert.equal(opened.origin, entry.origin);
    assert.equal(opened.pathname, login.path);
    assert.equal(opened.searchParams.get('code_challenge_method'), method);
    assert.equal(opened.searchParams.get('code_challenge'), challenge ?? null);
  }
});

test('browser form authorization keeps body PKCE and nonce and uses query state and scope when they overlap', async () => {
  const harness = setup();
  const url = new URL('/oauth2/authorize', identityProviderOrigin);
  url.searchParams.set('redirect_uri', auth.redirectUri);
  const verifier = 'synthetic-form-proof-123456789012345678901234567890';
  const nonce = 'body-driven-nonce';
  const body = new URLSearchParams({ client_id: auth.clientId, response_type: 'code', state: 'body-state', scope: `openid ${scope}`,
    acr_values: 'urn:safelayer:tws:policies:authentication:level:low', ui_locales: 'en', nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  const media = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const approveFresh = async () => {
    const login = location(await harness.send(url, { method: 'POST', headers: media, body }));
    assert.equal(login.pathname, '/authenticationendpoint/login.do');
    assert.equal(login.searchParams.get('nonce'), nonce);
    assert.equal(login.searchParams.get('state'), 'body-state');
    assert.equal(login.searchParams.get('scope'), `openid ${scope}`);
    const picker = await harness.send(login);
    const waiting = location(await submitAuthentication(harness, browserSignInFields(await picker.text(), 'sop3')));
    assert.deepEqual([...waiting.searchParams.keys()], [...[...login.searchParams.keys()].slice(0, -1), 'trx', 'authenticators']);
    assert.equal(waiting.searchParams.get('nonce'), nonce);
    assert.equal(waiting.searchParams.get('state'), 'body-state');
    assert.equal(waiting.searchParams.get('scope'), `openid ${scope}`);
    const controls = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
    const approval = await submitBrowserDecision(signingBrowser(harness), controls, 'approve');
    return harness.send(location(approval));
  };

  const exchange = async (callback: URL, expectedState: string, expectedScope: string) => {
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.deepEqual([...callback.searchParams.keys()], ['code', 'session_state', 'state']);
    assert.equal(callback.searchParams.get('state'), expectedState);
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const response = await harness.send('/idshub/token', { method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri, code_verifier: verifier }) });
    assert.equal(response.status, 200);
    const token = await response.json() as { id_token: string; scope: string };
    assert.equal(token.scope, expectedScope);
    const [, payload] = token.id_token.split('.');
    assert.ok(payload);
    assert.equal(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).nonce, nonce);
  };
  await exchange(location(await approveFresh()), 'body-state', `openid ${scope}`);

  url.searchParams.set('state', 'query-state');
  url.searchParams.set('scope', 'openid');
  const approved = await approveFresh();
  await exchange(location(approved), 'query-state', 'openid');
  const cookie = approved.headers.get('Set-Cookie')?.split(';')[0];
  assert.ok(cookie);
  body.set('prompt', 'none');
  const reused = location(await harness.send(url, { method: 'POST', headers: { ...media, Cookie: cookie }, body }));
  await exchange(reused, 'query-state', 'openid');
});

test('a malformed ID token hint returns the staged silent OpenID error for each callback carrier', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const wire = staging.browserAuthentication.openIdHint;
  const state = 'malformed-hint-state';
  const start = new URL('/oauth2/authorize', identityProviderOrigin);
  start.search = harness.client.authorize(state).search;
  start.searchParams.set('scope', 'openid ' + scope);
  start.searchParams.set('id_token_hint', 'synthetic-invalid');
  start.searchParams.set('nonce', 'synthetic-hint-nonce');
  start.searchParams.set('prompt', 'none');

  for (const responseType of ['code', 'code id_token']) {
    start.searchParams.set('response_type', responseType);
    for (const mode of ['query', 'fragment', 'form_post']) {
      start.searchParams.set('response_mode', mode);
      const response = await harness.send(start, { headers: { Cookie: cookie } });
      assertPassiveRequestCookies(response);
      assert.equal(response.headers.getSetCookie().length, 2);
      assert.equal(response.headers.get('Cache-Control'), null);
      let fields: URLSearchParams;
      if (mode === 'form_post') {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Content-Type'), 'text/html');
        assert.equal(response.headers.get('Vary'), 'accept-encoding');
        assert.equal(response.headers.get('Location'), null);
        const markup = await response.text();
        assert.ok(markup.includes('method="post" action="' + auth.redirectUri + '"'));
        fields = new URLSearchParams([...markup.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
          .map(([, name, value]): [string, string] => [name!, value!.replaceAll('&#39;', "'")]));
        assert.deepEqual([...fields.keys()], wire.malformedFormFields);
        assert.equal(fields.get('error_description'), wire.malformedFormDescription);
      } else {
        const callback = location(response);
        assert.equal(callback.origin + callback.pathname, auth.redirectUri);
        assert.equal(response.headers.get('Content-Type'), null);
        assert.equal(response.headers.get('Vary'), null);
        assert.equal(await response.text(), '');
        if (mode === 'fragment' || responseType !== 'code') {
          assert.equal(callback.search, '');
          fields = new URLSearchParams(callback.hash.slice(1));
        } else {
          assert.equal(callback.hash, '');
          fields = callback.searchParams;
        }
        assert.deepEqual([...fields.keys()], wire.malformedRedirectFields);
        assert.equal(fields.get('error_description'), wire.malformedRedirectDescription);
        assert.match(fields.get('session_state') ?? '', sessionStatePattern);
      }
      assert.equal(fields.get('error'), 'access_denied');
      assert.equal(fields.get('state'), state);
    }
  }

  start.searchParams.set('response_type', 'code');
  start.searchParams.delete('response_mode');
  start.searchParams.delete('prompt');
  const interactive = location(await harness.send(start, { headers: { Cookie: cookie } }));
  assert.deepEqual([...interactive.searchParams.keys()], ['code', 'session_state', 'state']);
});

test('an authenticated staging session delivers code and state in fragment and form_post response modes', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const state = 'synthetic state +/=';
  const sessionStates = new Set<string>();
  for (const [mode, openid] of [['fragment', true], ['form_post', true], ['form_post', false]] as const) {
    const authorize = harness.client.authorize(state);
    authorize.searchParams.set('response_mode', mode);
    authorize.searchParams.set('scope', openid ? scope + ' openid' : scope);
    const identity = location(await harness.send(authorize));
    const response = await harness.send(identity, { headers: { Cookie: cookie } });
    let fields: URLSearchParams;
    if (mode === 'fragment') {
      const callback = location(response);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(callback.search, '');
      fields = new URLSearchParams(callback.hash.slice(1));
      assert.deepEqual([...fields.keys()], ['code', 'session_state', 'state']);
    } else {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Content-Type'), 'text/html');
      assert.equal(response.headers.get('Location'), null);
      const body = await response.text();
      assert.ok(body.includes(`method="post" action="${auth.redirectUri}"`));
      fields = new URLSearchParams([...body.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
        .map(([, key, value]): [string, string] => [key!, value!]));
      assert.deepEqual([...fields.keys()], openid ? ['code', 'state', 'session_state'] : ['code', 'state']);
    }
    assert.equal(fields.get('state'), state);
    if (openid) {
      const sessionState = fields.get('session_state') ?? '';
      assert.match(sessionState, sessionStatePattern);
      assert.equal(sessionStates.has(sessionState), false);
      sessionStates.add(sessionState);
    }
    const code = fields.get('code');
    assert.ok(code);
    const token = await harness.send(providerOrigin + '/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(token.status, 200);
  }
});

test('callbacks preserve fixed query fields and distinguish an omitted state from an explicitly empty state', async () => {
  const registered = new URL(auth.redirectUri + '?tenant=synthetic&return=%2Fapp%3Fsection%3Dprofile');
  const harness = setup({ additionalCallbacks: { signIn: [registered.href] } });
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  for (const mode of ['query', 'fragment', 'form_post']) {
    for (const state of [undefined, '', 'Synthetic+ /&?%=']) {
      const start = new URL('/oauth2/authorize', identityProviderOrigin);
      start.search = harness.client.authorize('original').search;
      start.searchParams.set('response_mode', mode);
      start.searchParams.set('redirect_uri', registered.href);
      start.searchParams.set('scope', 'openid ' + scope);
      start.searchParams.set('prompt', 'none');
      if (state === undefined) start.searchParams.delete('state');
      else start.searchParams.set('state', state);
      const issued = await harness.send(start, { headers: { Cookie: cookie } });
      let result: URLSearchParams;
      if (mode === 'form_post') {
        assert.equal(issued.status, 200);
        const markup = await issued.text();
        assert.ok(markup.includes(`method="post" action="${registered.href.replaceAll('&', '&amp;')}"`));
        result = new URLSearchParams([...markup.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
          .map(([, name, value]): [string, string] => [name!, value!.replaceAll('&amp;', '&')]));
        assert.equal(result.has('tenant'), false);
      } else {
        const callback = location(issued);
        assert.equal(callback.origin + callback.pathname, registered.origin + registered.pathname);
        for (const [name, value] of registered.searchParams) assert.deepEqual(callback.searchParams.getAll(name), [value]);
        result = mode === 'fragment' ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
      }
      const expected = mode === 'form_post' && state === '' ? undefined : state;
      assert.equal(result.has('state'), expected !== undefined);
      assert.equal(result.get('state'), expected ?? null);
      assert.match(result.get('session_state') ?? '', sessionStatePattern);
      const code = result.get('code');
      assert.ok(code);
      const exchange = await harness.send(providerOrigin + '/idshub/token', {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: registered.href }),
      });
      assert.equal(exchange.status, 200);
    }
  }
});

test('the sandbox response types return the observed no-token, implicit-denial, and hybrid OpenID fields', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const contract = staging.browserAuthentication.openIdResponseTypes;
  const registeredScope = 'openid ' + scope + ' urn:synthetic:qa-oidc-session';
  const state = 'response-type-state';
  const nonce = 'response-type-nonce';
  for (const [type, mode, carrier, expectedKeys] of [
    ['none', undefined, 'query', contract.noResponse],
    ['id_token', undefined, 'fragment', contract.implicitDenied],
    ['token', undefined, 'fragment', contract.implicitDenied],
    ['id_token token', undefined, 'fragment', contract.implicitDenied],
    ['token', 'form_post', 'fragment', ['error', 'error_description', 'state']],
    ['code id_token', undefined, 'fragment', contract.codeAndIdToken],
    ['code id_token', 'query', 'fragment', contract.codeAndIdToken],
    ['code id_token', 'form_post', 'post', staging.nativeAuthentication.arabicPkce.hybridFormCallbackKeys],
    ['code token', undefined, 'fragment', contract.codeAndAccessToken],
    ['code token', 'form_post', 'post', staging.nativeAuthentication.arabicPkce.codeAndAccessTokenFormKeys],
    ['code id_token token', undefined, 'fragment', contract.codeAndBothTokens],
    ['code id_token token', 'form_post', 'post', contract.codeAndBothTokensForm],
  ] as const) {
    const start = harness.client.authorize(state);
    start.searchParams.set('scope', registeredScope);
    start.searchParams.set('response_type', type);
    start.searchParams.set('nonce', nonce);
    if (mode) start.searchParams.set('response_mode', mode);
    const identity = location(await harness.send(start));
    const response = await harness.send(identity, { headers: { Cookie: cookie } });
    let fields: URLSearchParams;
    if (carrier === 'post') {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Content-Type'), 'text/html');
      const markup = await response.text();
      fields = new URLSearchParams([...markup.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
        .map(([, key, value]): [string, string] => [key!, value!]));
    } else {
      const callback = location(response);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(carrier === 'fragment' ? callback.search : callback.hash, '');
      fields = carrier === 'fragment' ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
    }
    assert.deepEqual([...fields.keys()], expectedKeys);
    assert.equal(fields.get('state'), state);
    if (fields.has('session_state')) assert.match(fields.get('session_state') ?? '', sessionStatePattern);
    const code = fields.get('code');
    const idToken = fields.get('id_token');
    const accessToken = fields.get('access_token');
    if (fields.has('error')) {
      assert.equal(fields.get('error'), 'unauthorized_client');
      assert.equal(fields.get('error_description'), contract.implicitError);
    }
    if (idToken) {
      const [, payload] = idToken.split('.');
      const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8'));
      assert.equal(claims.c_hash, halfHash(code!));
      assert.equal(claims.at_hash, accessToken ? halfHash(accessToken) : undefined);
      assert.equal(claims.nbf, undefined);
      assert.equal(claims.nonce, nonce);
      assert.equal(claims.exp - claims.iat, 3600);
    }
    if (accessToken) {
      assert.equal(fields.get('scope'), carrier === 'fragment' ? contract.scopeFragment : contract.scopeForm);
      assert.equal(fields.get('token_type'), 'Bearer');
      assert.equal(fields.get('expires_in'), '3600');
      const profile = await harness.send(providerOrigin + '/idshub/userinfo', { headers: { Authorization: `Bearer ${accessToken}` } });
      assert.equal(profile.status, 200);
    }
    if (code) {
      const exchange = await harness.send(providerOrigin + '/idshub/token', {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
      });
      assert.equal(exchange.status, 200);
      const issued = await exchange.json() as { id_token: string };
      const exchangedClaims = JSON.parse(Buffer.from(issued.id_token.split('.')[1]!, 'base64url').toString('utf8'));
      assert.equal(Object.hasOwn(exchangedClaims, 'sid'), !idToken);
      assert.match(exchangedClaims.isk ?? '', /^[a-f0-9]{64}$/);
      assert.equal(exchangedClaims.nonce, nonce);
    }
  }
});

test('fresh browser hybrid form-post sign-in preserves its callback and exchange claims', async () => {
  const contract = staging.browserAuthentication.openIdResponseTypes;
  for (const [responseType, expectedFields] of [
    ['code id_token', staging.nativeAuthentication.arabicPkce.hybridFormCallbackKeys],
    ['code id_token token', contract.codeAndBothTokensForm],
  ] as const) {
    const harness = setup();
    const start = harness.client.authorize('fresh-hybrid-state');
    const nonce = 'fresh-hybrid-nonce';
    start.searchParams.set('scope', `openid ${scope} urn:synthetic:fresh-hybrid`);
    start.searchParams.set('response_type', responseType);
    start.searchParams.set('response_mode', 'form_post');
    start.searchParams.set('nonce', nonce);
    const identity = location(await harness.send(start));
    const login = location(await harness.send(identity));
    const picker = await harness.send(login);
    const waiting = location(await submitAuthentication(harness, browserSignInFields(await picker.text(), 'sop3')));
    const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
    const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
    const callback = await harness.send(location(approved));
    assert.equal(callback.status, 200);
    assert.equal(callback.headers.get('Content-Type'), 'text/html');
    assert.equal(callback.headers.get('Vary'), 'accept-encoding');
    assert.ok(callback.headers.getSetCookie().some(cookie => /^opbs=[^;]+; Path=\/; Secure; SameSite=None$/.test(cookie)));
    const markup = await callback.text();
    const fields = new URLSearchParams([...markup.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
      .map(([, key, value]): [string, string] => [key!, value!]));
    assert.deepEqual([...fields.keys()], expectedFields);
    assert.equal(fields.get('state'), 'fresh-hybrid-state');
    assert.match(fields.get('session_state') ?? '', sessionStatePattern);
    const code = fields.get('code');
    const accessToken = fields.get('access_token');
    const frontIdToken = fields.get('id_token');
    assert.ok(code && frontIdToken);
    const front = JSON.parse(Buffer.from(frontIdToken.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    assert.equal(front.c_hash, halfHash(code));
    assert.equal(front.at_hash, accessToken ? halfHash(accessToken) : undefined);
    assert.equal(front.nonce, nonce);
    assert.equal(Object.hasOwn(front, 'nbf'), false);
    assert.equal(typeof front.sid, 'string');
    const exchanged = await harness.send('/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(exchanged.status, 200);
    const token = await exchanged.json() as { access_token: string; id_token: string };
    if (accessToken) assert.equal(token.access_token, accessToken);
    assert.notEqual(token.id_token, frontIdToken);
    const back = JSON.parse(Buffer.from(token.id_token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    assert.equal(back.sub, front.sub);
    assert.equal(back.nonce, nonce);
    assert.equal(typeof back.nbf, 'number');
    assert.equal(Object.hasOwn(back, 'sid'), false);
    assert.match(String(back.isk), /^[a-f0-9]{64}$/);
  }
});

test('hybrid authorization requires a separate OpenID scope and uses the staged error carriers', async () => {
  const harness = setup();
  const state = 'hybrid-no-openid';
  const description = `Request with 'client_id' = '${auth.clientId}' has 'response_type' for 'hybrid flow'; but 'openid' scope not found.`;
  const cases = [
    { requested: scope, responseType: 'code token', mode: undefined },
    ...['\u00a0', '\u2003'].flatMap(separator => ['query', 'fragment', 'form_post'].map(mode => ({
      requested: 'openid' + separator + scope, responseType: 'code id_token', mode,
    }))),
  ];
  for (const { requested, responseType, mode } of cases) {
    const start = harness.client.authorize(state);
    start.searchParams.set('scope', requested);
    start.searchParams.set('response_type', responseType);
    start.searchParams.set('nonce', 'hybrid-scope-check');
    if (mode) start.searchParams.set('response_mode', mode);
    const identity = location(await harness.send(start));
    assert.equal(identity.searchParams.get('scope'), requested);
    const response = await harness.send(identity);
    assert.equal(response.headers.get('Cache-Control'), null);
    assert.equal(response.headers.get('Set-Cookie'), null);

    if (mode === 'form_post') {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Content-Type'), 'text/html');
      assert.equal(response.headers.get('Vary'), 'accept-encoding');
      assert.equal(response.headers.get('Location'), null);
      const markup = await response.text();
      assert.ok(markup.includes(`method="post" action="${auth.redirectUri}"`));
      const fields = [...markup.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
        .map(([, name, value]) => [name, value!.replaceAll('&#39;', "'")]);
      assert.deepEqual(fields, [['error', 'invalid_request'], ['error_description', description], ['state', state]]);
    } else {
      const callback = location(response);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(callback.search, '');
      assert.deepEqual([...response.headers.keys()], ['location']);
      assert.equal(await response.text(), '');
      assert.deepEqual([...new URLSearchParams(callback.hash.slice(1))], [
        ['error_description', description], ['state', state], ['error', 'invalid_request'],
      ]);
    }
  }
});

test('device authorization sends the sandbox denial to the identity host without an application callback', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const start = harness.client.authorize('device-state');
  start.searchParams.set('response_type', 'device');
  for (const openid of [false, true]) {
    start.searchParams.set('scope', openid ? 'openid ' + scope : scope);
    const identity = location(await harness.send(start));
    const login = location(await harness.send(identity));
    assert.equal(login.pathname, '/authenticationendpoint/login.do');
    assert.equal(login.searchParams.get('response_type'), 'device');
    assert.equal(login.searchParams.has('tenantDomain'), openid);
    const denied = location(await harness.send(identity, { headers: { Cookie: cookie } }));
    assert.equal(denied.origin, identityProviderOrigin);
    assert.equal(denied.pathname, '/oauth2/null');
    assert.deepEqual([...denied.searchParams.keys()], ['error', 'error_description', 'state']);
    assert.deepEqual(Object.fromEntries(denied.searchParams), {
      error: 'unauthorized_client', error_description: staging.browserAuthentication.openIdResponseTypes.implicitError,
      state: 'device-state',
    });
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const landing = await harness.send(denied, { method });
      assert.equal(landing.status, 403);
      assert.deepEqual([...landing.headers], [['content-type', 'text/html']]);
      const markup = await landing.text();
      if (method === 'HEAD') assert.equal(markup, '');
      else assert.match(markup, /<title>Access Denied<\/title>/);
    }
  }
});
