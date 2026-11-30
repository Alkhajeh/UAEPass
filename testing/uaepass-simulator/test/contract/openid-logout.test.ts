import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { identityProviderOrigin, providerOrigin } from '../../src/index.js';
import { basicCredentials } from '../../src/shared/http.js';
import { assertResponse, auth, authorize, setup, uuid, type TokenResponse } from '../support/contract.js';
import { personas, staging } from '../support/fixtures.js';
import { generalProfileScope as scope, location, sessionStatePattern } from '../support/openid.js';

const discoveryPath = '/oauth2/token/.well-known/openid-configuration';

test('anonymous OpenID logout preserves state, reaches provider confirmation, and rejects malformed hints', async () => {
  const harness = setup();
  const discovery = await (await harness.send(identityProviderOrigin + discoveryPath)).json() as { end_session_endpoint: string };
  const endpoint = discovery.end_session_endpoint;
  const state = 'synthetic & + state';
  const callback = auth.logoutRedirectUri;
  for (const [query, method, form, expected] of [
    ['', 'GET', undefined, undefined],
    ['', 'HEAD', undefined, undefined],
    ['', 'POST', { state }, state],
    ['?state=first&state=second', 'POST', { state }, 'first'],
    ['?state=&id_token_hint=synthetic-invalid', 'GET', undefined, undefined],
    ['?' + new URLSearchParams({ state, post_logout_redirect_uri: callback }), 'GET', undefined, state],
    ['?' + new URLSearchParams([
      ['post_logout_redirect_uri', ''], ['post_logout_redirect_uri', callback], ['id_token_hint', 'synthetic-invalid'],
    ]), 'GET', undefined, undefined],
  ] as const) {
    const response = await harness.send(endpoint + query, { method, ...(form && { body: new URLSearchParams(form) }) });
    const target = location(response);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    assert.equal(target.pathname, '/authenticationendpoint/oauth2_logout.do');
    assert.deepEqual([...target.searchParams.keys()], expected !== undefined ? ['state', 'crId'] : ['crId']);
    assert.equal(target.searchParams.get('state'), expected ?? null);
    assert.match(target.searchParams.get('crId') ?? '', uuid);
    for (const landingMethod of ['GET', 'HEAD', 'POST']) {
      const landing = await harness.send(target, { method: landingMethod });
      assert.equal(landing.status, 200);
      assert.equal(landing.headers.get('Content-Type'), 'text/html;charset=UTF-8');
      assert.equal(landing.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
      assert.match(landing.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
      const markup = await landing.text();
      if (landingMethod === 'HEAD') assert.equal(markup, '');
      else {
        assert.match(markup, /<html lang="en-US">/);
        assert.match(markup, /<title>UAE PASS<\/title>[\s\S]*You have successfully logged out\./);
        assert.doesNotMatch(markup, /<form\b/);
      }
    }
  }
  for (const [url, allowed] of [
    [endpoint, 'GET, HEAD, POST, TRACE, OPTIONS'],
    [identityProviderOrigin + '/authenticationendpoint/oauth2_logout.do', 'GET, HEAD, POST, OPTIONS'],
  ] as const) {
    const options = await harness.send(url, { method: 'OPTIONS' });
    assert.equal(options.status, 200);
    assert.deepEqual([...options.headers], [['allow', allowed]]);
    assert.equal(await options.text(), '');
  }
  const upperForm = await harness.send(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'APPLICATION/X-WWW-FORM-URLENCODED' },
    body: new URLSearchParams({ client_id: 'synthetic-unknown', logout_hint: 'synthetic-hint', ui_locales: 'ar', state }),
  });
  const upperTarget = location(upperForm);
  assert.deepEqual([...upperTarget.searchParams.keys()], ['state', 'crId']);
  assert.equal(upperTarget.searchParams.get('state'), state);
  const confirmation = identityProviderOrigin + '/authenticationendpoint/oauth2_logout.do';
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const unsupported = await harness.send(confirmation, { method });
    assert.equal(unsupported.status, 405);
    assert.equal(unsupported.headers.get('Allow'), 'GET, HEAD, POST, OPTIONS');
    assert.equal(unsupported.headers.get('Content-Type'), 'text/html;charset=UTF-8');
    assert.match(unsupported.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
    assert.equal(unsupported.headers.get('Cache-Control'), null);
    assert.match(await unsupported.text(), /<html lang="en-US">/);
  }
  const errorDescription = 'Error occurred while extracting data from id token.';
  const badHint = await harness.send(endpoint + '?' + new URLSearchParams({
    id_token_hint: 'synthetic-invalid', post_logout_redirect_uri: callback, state,
  }));
  const rejected = location(badHint);
  assert.deepEqual([...badHint.headers.keys()], ['location']);
  assert.equal(rejected.pathname, '/authenticationendpoint/oauth2_error.do');
  assert.deepEqual([...rejected.searchParams.keys()], ['oauthErrorCode', 'oauthErrorMsg', 'crId']);
  assert.equal(rejected.searchParams.get('oauthErrorCode'), 'access_denied');
  assert.equal(rejected.searchParams.get('oauthErrorMsg'), errorDescription);
  assert.match(rejected.searchParams.get('crId') ?? '', uuid);
  assert.match(await (await harness.send(rejected)).text(), /Error occurred while extracting data from id token\./);
  const badClaims = await harness.send(endpoint + '?' + new URLSearchParams({
    id_token_hint: ['eyJhbGciOiJSUzI1NiJ9', 'eyJzdWIiOiJzeW50aGV0aWMifQ', 'c3ludGhldGlj'].join('.'),
    post_logout_redirect_uri: callback,
  }));
  assert.equal(badClaims.status, 500);
  assert.equal(badClaims.headers.get('Content-Type'), 'text/html;charset=UTF-8');
  assert.match(badClaims.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/; Secure; HttpOnly$/);
});

test('anonymous OpenID logout uses the provider page for registered and unknown client IDs', async () => {
  const harness = setup();
  const endpoint = identityProviderOrigin + '/oidc/logout';
  const callback = auth.logoutRedirectUri;
  const state = 'synthetic-logout-client';
  for (const clientId of [auth.clientId, 'synthetic-unknown']) {
    const query = new URLSearchParams({ client_id: clientId, post_logout_redirect_uri: callback, state });
    const response = await harness.send(endpoint + '?' + query);
    const target = location(response);
    assert.equal(target.origin, identityProviderOrigin);
    assert.equal(target.pathname, '/authenticationendpoint/oauth2_logout.do');
    assert.deepEqual([...target.searchParams.keys()], ['state', 'crId']);
    assert.equal(target.searchParams.get('state'), state);
    assert.match(target.searchParams.get('crId') ?? '', uuid);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
  }
});

test('anonymous OpenID logout preserves state and decodes the staged form charset variants', async () => {
  const harness = setup();
  const endpoint = new URL('/oidc/logout', identityProviderOrigin);
  const { openIdStateSamples, openIdFormSamples } = staging.browserLogout;

  async function assertLogoutState(response: Response, state: string | null) {
    const target = location(response);
    assert.equal(target.origin, identityProviderOrigin);
    assert.equal(target.pathname, '/authenticationendpoint/oauth2_logout.do');
    assert.deepEqual([...target.searchParams.keys()], state === null ? ['crId'] : ['state', 'crId']);
    assert.match(target.searchParams.get('crId') ?? '', uuid);
    assert.equal(target.searchParams.get('state'), state);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    return target.search.match(/[?&]state=([^&]*)/)?.[1] ?? null;
  }

  for (const { value, encoded } of openIdStateSamples) {
    const fields = new URLSearchParams({ client_id: auth.clientId, post_logout_redirect_uri: auth.logoutRedirectUri });
    if (value !== null) fields.set('state', value);
    const query = new URL(endpoint);
    query.search = fields.toString();
    const expected = value === '' ? null : value;
    const get = await harness.send(query);
    assert.equal(await assertLogoutState(get, expected), encoded);
    const post = await harness.send(endpoint, { method: 'POST', body: fields });
    assert.equal(await assertLogoutState(post, expected), encoded);
  }
  for (const { media, body, returnedState } of openIdFormSamples) {
    const response = await harness.send(endpoint, {
      method: 'POST', body: new TextEncoder().encode(body),
      ...(media && { headers: { 'Content-Type': media } }),
    });
    await assertLogoutState(response, returnedState);
  }
});

async function pendingCodesBeforeLogout(harness: ReturnType<typeof setup>, cookie: string) {
  const codes: { code: string; endpoint: string; cache: string | null; pragma: string | null }[] = [];
  for (const [endpoint, cache, pragma] of [
    [providerOrigin + '/idshub/token', null, null], [identityProviderOrigin + '/oauth2/token', 'no-store', 'no-cache'],
  ] as const) {
    const state = new URL(endpoint).pathname;
    const start = harness.client.authorize(state);
    start.searchParams.set('prompt', 'none');
    start.searchParams.set('scope', 'openid ' + scope);
    const entry = location(await harness.send(start));
    const callback = location(await harness.send(entry, { headers: { Cookie: cookie } }));
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.equal(callback.searchParams.get('state'), state);
    const code = callback.searchParams.get('code');
    assert.ok(code);
    assert.ok(codes.every(pending => pending.code !== code));
    codes.push({ code, endpoint, cache, pragma });
  }
  return codes;
}

async function assertCodesExchangeAfterLogout(
  harness: ReturnType<typeof setup>, codes: Awaited<ReturnType<typeof pendingCodesBeforeLogout>>,
) {
  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const token = staging.authenticationToken;
  const inactive = staging.authenticationErrors.inactiveGrant;
  for (const { code, endpoint, cache, pragma } of codes) {
    const request = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri });
    const send = () => harness.send(endpoint, { method: 'POST', headers, body: request });
    const exchange = await send();
    assert.equal(exchange.status, 200);
    assert.equal(exchange.headers.get('Content-Type'), 'application/json');
    assert.equal(exchange.headers.get('Cache-Control'), cache);
    assert.equal(exchange.headers.get('Pragma'), pragma);
    const issued = await exchange.json() as TokenResponse & { id_token: string };
    assert.deepEqual(Object.keys(issued), token.openIdFieldOrder);
    assert.equal(issued.scope, 'openid ' + scope);
    assert.equal(issued.token_type, 'Bearer');
    assert.ok(issued.access_token);
    assert.ok(issued.id_token);

    const repeated = await send();
    assert.equal(repeated.status, inactive.status);
    assert.deepEqual(await repeated.json(), { error: inactive.error, error_description: inactive.description });
  }
}

async function readBearerOnBothHosts(harness: ReturnType<typeof setup>, accessToken: string) {
  const profiles: Record<string, unknown>[] = [];
  const profile = staging.residentSop3UserInfo;
  const introspection = staging.authenticationIntrospection.active;
  for (const [base, cache] of [[providerOrigin + '/idshub', null], [identityProviderOrigin + '/oauth2', 'no-store']] as const) {
    const userInfo = await harness.send(base + '/userinfo', { headers: { Authorization: `Bearer ${accessToken}` } });
    const claims = await assertResponse(userInfo, {
      ...profile, headers: { ...profile.headers, 'cache-control': cache, 'www-authenticate': null },
    });
    const inspected = await harness.send(base + '/introspect', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ token: accessToken }),
    });
    const validation = await assertResponse(inspected, introspection);
    assert.equal(validation.active, true);
    assert.equal(validation.sub, claims.sub);
    profiles.push(claims);
  }
  return profiles;
}

test('authenticated OpenID logout ends the matched provider session and leaves its access token active', async () => {
  const registered = auth.logoutRedirectUri + '?flow=reset%20profile&state=fixed-first&flag&state=fixed-second';
  const harness = setup({ additionalCallbacks: { logout: [registered] } });
  const { code, cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const discovery = await (await harness.send(identityProviderOrigin + discoveryPath)).json() as { end_session_endpoint: string };
  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const issued = await harness.send(providerOrigin + '/idshub/token', {
    method: 'POST', headers, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
  });
  const tokens = await issued.json() as { id_token: string; access_token: string };
  const profilesBefore = await readBearerOnBothHosts(harness, tokens.access_token);
  const endpoint = discovery.end_session_endpoint;
  const logoutState = 'signed out + from=app';
  const fields = new URLSearchParams({
    client_id: auth.clientId,
    id_token_hint: tokens.id_token, post_logout_redirect_uri: auth.logoutRedirectUri + 'unregistered', state: logoutState,
  });
  const invalid = await harness.send(endpoint + '?' + fields, { headers: { Cookie: cookie } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('Location'), null);

  fields.set('post_logout_redirect_uri', registered);
  fields.set('client_id', 'synthetic-other-client');
  const wrongClient = await harness.send(endpoint, { method: 'POST', headers: { Cookie: cookie }, body: fields });
  assert.equal(wrongClient.status, 400);
  assert.deepEqual(await wrongClient.json(), { error: 'invalid_request' });
  assert.equal(wrongClient.headers.get('Location'), null);
  assert.deepEqual(wrongClient.headers.getSetCookie(), []);

  const pendingCodes = await pendingCodesBeforeLogout(harness, cookie);
  fields.set('client_id', auth.clientId);
  const response = await harness.send(endpoint, { method: 'POST', headers: { Cookie: cookie }, body: fields });
  assert.deepEqual([...response.headers.keys()], ['location', 'set-cookie', 'set-cookie', 'set-cookie']);
  assert.equal(await response.text(), '');
  const callback = location(response);
  assert.equal(callback.origin + callback.pathname, auth.logoutRedirectUri);
  assert.ok(callback.href.startsWith(registered + '&'));
  assert.deepEqual([...callback.searchParams.keys()], ['flow', 'state', 'flag', 'state', 'state', 'sp', 'crId', 'tenantDomain']);
  assert.deepEqual(callback.searchParams.getAll('state'), ['fixed-first', 'fixed-second', logoutState]);
  assert.equal(callback.searchParams.get('sp'), staging.browserAuthentication.entryContext.application);
  assert.match(callback.searchParams.get('crId') ?? '', uuid);
  assert.equal(callback.searchParams.get('tenantDomain'), 'carbon.super');
  assert.deepEqual(response.headers.getSetCookie().slice(0, 2), [
    'opbs=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Path=/; Secure; SameSite=None',
    'commonAuthId=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Path=/; Secure; HttpOnly; SameSite=None',
  ]);
  assert.match(response.headers.getSetCookie()[2] ?? '', /^uaepass_simulator_session=; .*Max-Age=0$/);

  const signIn = harness.client.authorize('after-logout');
  signIn.searchParams.set('prompt', 'none');
  const identity = location(await harness.send(signIn));
  const denied = location(await harness.send(identity, { headers: { Cookie: cookie } }));
  assert.deepEqual(Object.fromEntries(denied.searchParams), {
    error_description: 'Authentication required', state: 'after-logout', error: 'login_required',
  });
  assert.deepEqual(await readBearerOnBothHosts(harness, tokens.access_token), profilesBefore);
  await assertCodesExchangeAfterLogout(harness, pendingCodes);
});

for (const expiredBy of [undefined, staging.browserAuthentication.openIdHint.sameSubjectExpiredBySeconds]) {
  test(`a ${expiredBy === undefined ? 'still-valid' : 'recently expired'} ID token hint from a previous session matches the same approved subject`, async () => {
    const harness = setup();
    const first = await authorize(harness, 'sop3', ['openid', scope]);
    const exchange = async (code: string) => {
      const response = await harness.send('/idshub/token', {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
      });
      assert.equal(response.status, 200);
      return (await response.json() as { id_token: string }).id_token;
    };
    const claims = (hint: string) =>
      JSON.parse(Buffer.from(hint.split('.')[1]!, 'base64url').toString()) as { sid: string; sub: string; exp: number };
    const previousHint = await exchange(first.code);
    const firstClaims = claims(previousHint);
    if (expiredBy !== undefined) {
      harness.advance((firstClaims.exp + expiredBy) * 1000 - harness.now());
      assert.equal(harness.now() / 1000 - firstClaims.exp, expiredBy);
    }
    const current = await authorize(harness, 'sop3', ['openid', scope]);
    assert.notEqual(first.cookie, current.cookie);
    const currentHint = await exchange(current.code);
    const currentClaims = claims(currentHint);
    assert.ok(currentClaims.exp > harness.now() / 1000);
    assert.equal(firstClaims.sub, currentClaims.sub);
    assert.notEqual(firstClaims.sid, currentClaims.sid);

    const app = harness.client.authorize('renewed-session');
    const passive = new URL('/oauth2/authorize' + app.search, identityProviderOrigin);
    passive.searchParams.set('prompt', 'none');
    passive.searchParams.set('scope', 'openid ' + scope);
    const currentCookies = { headers: { Cookie: current.cookie } };
    for (const hint of [currentHint, previousHint]) {
      passive.searchParams.set('id_token_hint', hint);
      const callback = location(await harness.send(passive, currentCookies));
      assert.deepEqual([...callback.searchParams.keys()], ['code', 'session_state', 'state']);
      assert.equal(callback.searchParams.get('state'), 'renewed-session');
    }
    const anonymous = location(await harness.send(passive));
    assert.equal(anonymous.searchParams.get('error'), 'login_required');
    const anotherPersona = await authorize(harness, 'sop2', ['openid', scope]);
    const rejected = location(await harness.send(passive, { headers: { Cookie: anotherPersona.cookie } }));
    assert.equal(rejected.searchParams.get('error'), 'access_denied');

    const logout = new URL('/oidc/logout', identityProviderOrigin);
    logout.search = new URLSearchParams({
      id_token_hint: previousHint, post_logout_redirect_uri: auth.logoutRedirectUri, state: 'renewed-logout',
    }).toString();
    const logoutResponse = await harness.send(logout, currentCookies);
    const confirmation = location(logoutResponse);
    assert.equal(confirmation.origin + confirmation.pathname, auth.logoutRedirectUri);
    assert.deepEqual([...confirmation.searchParams.keys()], ['state', 'sp', 'crId', 'tenantDomain']);
    assert.equal(confirmation.searchParams.get('state'), 'renewed-logout');
    assert.deepEqual(logoutResponse.headers.getSetCookie().map((value) => value.split('=')[0]), [
      'opbs', 'commonAuthId', 'uaepass_simulator_session',
    ]);
    passive.searchParams.delete('id_token_hint');
    const afterLogout = location(await harness.send(passive, currentCookies));
    assert.deepEqual([...afterLogout.searchParams.keys()], ['error_description', 'state', 'error']);
    assert.equal(afterLogout.searchParams.get('error'), 'login_required');
  });
}

test('OpenID logout without a hint clears an active session and displays provider confirmation', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const endpoint = new URL('/oidc/logout', identityProviderOrigin);
  endpoint.search = String(new URLSearchParams({ post_logout_redirect_uri: auth.logoutRedirectUri, state: 'no-hint' }));
  const response = await harness.send(endpoint, { headers: { Cookie: cookie } });
  const callback = location(response);
  assert.equal(callback.pathname, '/authenticationendpoint/oauth2_logout.do');
  assert.deepEqual([...callback.searchParams.keys()], ['state', 'crId', 'tenantDomain']);
  assert.equal(callback.searchParams.get('state'), 'no-hint');
  assert.match(callback.searchParams.get('crId') ?? '', uuid);
  assert.equal(callback.searchParams.get('tenantDomain'), 'carbon.super');
  assert.ok(response.headers.getSetCookie().some((value) => value.startsWith('opbs=; Max-Age=0;')));
  assert.ok(response.headers.getSetCookie().some((value) => value.startsWith('commonAuthId=; Max-Age=0;')));
  const landing = await harness.send(callback);
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /You have successfully logged out\./);

  const start = harness.client.authorize('after-no-hint');
  start.searchParams.set('prompt', 'none');
  const identity = location(await harness.send(start));
  const denied = location(await harness.send(identity, { headers: { Cookie: cookie } }));
  assert.equal(denied.searchParams.get('error'), 'login_required');
});

test('OpenID logout with a matching hint and no callback ends the session at the provider confirmation', async () => {
  const harness = setup();
  const { cookie, code } = await authorize(harness, 'sop3', ['openid', scope]);
  const issued = await harness.send('/idshub/token', {
    method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
  });
  assert.equal(issued.status, 200);
  const { id_token: hint } = await issued.json() as { id_token: string };
  const endpoint = new URL('/oidc/logout', identityProviderOrigin);
  endpoint.search = new URLSearchParams({ id_token_hint: hint, state: 'hint-only-logout' }).toString();
  const response = await harness.send(endpoint, { headers: { Cookie: cookie } });
  const confirmation = location(response);
  assert.equal(confirmation.origin, identityProviderOrigin);
  assert.equal(confirmation.pathname, '/authenticationendpoint/oauth2_logout.do');
  assert.deepEqual([...confirmation.searchParams.keys()], ['state', 'sp', 'crId', 'tenantDomain']);
  assert.equal(confirmation.searchParams.get('state'), 'hint-only-logout');
  assert.equal(confirmation.searchParams.get('sp'), staging.browserAuthentication.entryContext.application);
  for (const name of ['opbs', 'commonAuthId']) {
    assert.ok(response.headers.getSetCookie().some(value => value.startsWith(`${name}=; Max-Age=0;`)));
  }
  const done = await harness.send(confirmation);
  assert.equal(done.status, 200);
  assert.equal(done.headers.get('Content-Type'), 'text/html;charset=UTF-8');
  assert.match(await done.text(), /You have successfully logged out\./);
  const start = new URL('/oauth2/authorize' + harness.client.authorize('after-only-hint').search, identityProviderOrigin);
  start.searchParams.set('prompt', 'none');
  const denied = location(await harness.send(start, { headers: { Cookie: cookie } }));
  assert.equal(denied.searchParams.get('error'), 'login_required');
});

test('standard logout requires a fresh approval and reuses the still-active bearer token', async () => {
  const harness = setup();
  const first = await authorize(harness, 'sop3', ['openid', scope]);
  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const tokenFor = async (code: string) => {
    const response = await harness.send(providerOrigin + '/idshub/token', {
      method: 'POST', headers, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(response.status, 200);
    return await response.json() as { access_token: string; id_token: string };
  };
  const original = await tokenFor(first.code);
  const profilesBefore = await readBearerOnBothHosts(harness, original.access_token);
  const passive = harness.client.authorize('passive-hint');
  passive.searchParams.set('prompt', 'none');
  passive.searchParams.set('scope', 'openid ' + scope);
  passive.searchParams.set('id_token_hint', original.id_token);
  const challenge = new URL('/oauth2/authorize' + passive.search, identityProviderOrigin);
  const matched = location(await harness.send(challenge, { headers: { Cookie: first.cookie } }));
  assert.deepEqual([...matched.searchParams.keys()], ['code', 'session_state', 'state']);
  assert.equal(matched.searchParams.get('state'), 'passive-hint');
  const pendingCodes = await pendingCodesBeforeLogout(harness, first.cookie);
  for (const attempt of [1, 2]) {
    const start = location(await harness.send(harness.client.logout()));
    assert.equal(start.pathname, '/commonauth');
    const clearing = await harness.send(start, { headers: { Cookie: first.cookie } });
    const next = location(clearing);
    assert.equal(next.pathname, '/trustedx-authserver/digitalid-idp/logout');
    assert.equal(location(await harness.send(next)).href, auth.logoutRedirectUri);
    assert.equal(clearing.headers.has('Set-Cookie'), attempt === 1);
  }
  assert.deepEqual(await readBearerOnBothHosts(harness, original.access_token), profilesBefore);

  const rejected = location(await harness.send(challenge, { headers: { Cookie: first.cookie } }));
  assert.deepEqual([...rejected.searchParams.keys()], ['error_description', 'state', 'error']);
  assert.equal(rejected.searchParams.get('error'), 'login_required');
  assert.equal(rejected.searchParams.get('state'), 'passive-hint');
  await assertCodesExchangeAfterLogout(harness, pendingCodes);

  const fresh = await authorize(harness, 'sop3', ['openid', scope]);
  const nextToken = await tokenFor(fresh.code);
  assert.equal(nextToken.access_token, original.access_token);
  assert.notEqual(nextToken.id_token, original.id_token);
});

for (const logoutKind of ['standard', 'OpenID'] as const) {
  test(`OAuth and OpenID consent can report denial after ${logoutKind} logout`, async () => {
    const harness = setup();
    const scopes = logoutKind === 'OpenID' ? ['openid', scope] : [scope];
    const { code, cookie } = await authorize(harness, 'sop3', scopes);
    const { oauthConsent, openIdConsent } = staging.browserAuthentication;
    const submit = new URL(openIdConsent.formPath, identityProviderOrigin);
    const modes = logoutKind === 'OpenID' ? ['query', 'fragment', 'form_post'] : ['query'];
    const pending: { openId: boolean; id: string; state: string; mode: string }[] = [];

    for (const openId of [false, true]) {
      for (const mode of modes) {
        const state = `${openId ? 'openid' : 'oauth'}-consent-before-logout-${mode}`;
        const start = harness.client.authorize(state);
        start.searchParams.set('scope', openId ? 'openid ' + scope : scope);
        start.searchParams.set('prompt', 'consent');
        start.searchParams.set('response_mode', mode);
        const entry = location(await harness.send(start));
        const consent = location(await harness.send(entry, { headers: { Cookie: cookie } }));
        assert.equal(consent.pathname, openId ? openIdConsent.path : oauthConsent.path);
        const id = consent.searchParams.get('sessionDataKeyConsent');
        assert.ok(id);
        assert.equal((await harness.send(consent, { headers: { Cookie: cookie } })).status, 200);
        pending.push({ openId, id, state, mode });
      }
    }

    if (logoutKind === 'OpenID') {
      const issued = await harness.send(providerOrigin + '/idshub/token', {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
      });
      assert.equal(issued.status, 200);
      const { id_token } = await issued.json() as { id_token: string };
      assert.ok(id_token);
      const ended = await harness.send(identityProviderOrigin + '/oidc/logout', {
        method: 'POST', headers: { Cookie: cookie }, body: new URLSearchParams({
          id_token_hint: id_token, post_logout_redirect_uri: auth.logoutRedirectUri, state: 'consent-logout',
        }),
      });
      const callback = location(ended);
      assert.equal(callback.origin + callback.pathname, auth.logoutRedirectUri);
      assert.equal(callback.searchParams.get('state'), 'consent-logout');
      assert.ok(ended.headers.getSetCookie().some(value => value.startsWith('commonAuthId=;')));
      assert.ok(ended.headers.getSetCookie().some(value => value.startsWith('opbs=;')));
    } else {
      const logout = new URL('/idshub/logout', providerOrigin);
      logout.searchParams.set('redirect_uri', auth.logoutRedirectUri);
      const commonAuth = location(await harness.send(logout));
      const ended = await harness.send(commonAuth, { headers: { Cookie: cookie } });
      assert.ok(ended.headers.getSetCookie().some(value => value.startsWith('commonAuthId=;')));
      assert.equal(location(await harness.send(location(ended))).href, auth.logoutRedirectUri);
    }

    for (const { openId, id, state, mode } of pending) {
      const send = (decision: 'approve' | 'deny') => harness.send(submit, {
        method: 'POST', body: new URLSearchParams({ ...(openId && { user_claims_consent: 'true' }), sessionDataKeyConsent: id, consent: decision }),
      });
      const approval = location(await send('approve'));
      assert.equal(approval.origin, identityProviderOrigin);
      assert.equal(approval.pathname, '/authenticationendpoint/oauth2_error.do');
      assert.equal(approval.searchParams.get('oauthErrorCode'), 'invalid_request');

      const denied = await send('deny');
      assert.equal(denied.headers.get('Cache-Control'), null);
      let fields: URLSearchParams;
      if (mode === 'form_post') {
        assert.equal(denied.status, 200);
        assert.equal(denied.headers.get('Content-Type'), 'text/html');
        assert.equal(denied.headers.get('Vary'), 'accept-encoding');
        assert.equal(denied.headers.get('Location'), null);
        const form = await denied.text();
        assert.ok(form.includes(`method="post" action="${auth.redirectUri}"`));
        fields = new URLSearchParams([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
          .map(([, name, value]): [string, string] => [name!, value!]));
        assert.deepEqual([...fields.keys()], openIdConsent.denyFormPostFields);
        assert.match(fields.get('session_state') ?? '', sessionStatePattern);
        fields.delete('session_state');
      } else {
        const callback = location(denied);
        assert.equal(callback.origin + callback.pathname, auth.redirectUri);
        assert.equal(callback.hash !== '', mode === 'fragment');
        assert.deepEqual([...denied.headers.keys()], ['location']);
        assert.equal(await denied.text(), '');
        fields = mode === 'fragment' ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
      }
      assert.deepEqual([...fields], [...Object.entries(openIdConsent.denied), ['state', state]]);

      const repeated = location(await send('deny'));
      assert.equal(repeated.origin, identityProviderOrigin);
      assert.equal(repeated.pathname, '/authenticationendpoint/oauth2_error.do');
      assert.equal(repeated.searchParams.get('oauthErrorCode'), 'invalid_request');
    }

    const passive = harness.client.authorize('after-consent-logout');
    passive.searchParams.set('prompt', 'none');
    const entry = location(await harness.send(passive));
    const callback = location(await harness.send(entry));
    assert.equal(callback.searchParams.get('error'), 'login_required');
    assert.equal(callback.searchParams.get('state'), 'after-consent-logout');
    assert.equal(callback.searchParams.has('code'), false);
    const fresh = await authorize(harness, 'sop3', [scope]);
    assert.equal((await harness.client.exchange(fresh.code)).uuid, personas.sop3.profile.uuid);
  });
}
