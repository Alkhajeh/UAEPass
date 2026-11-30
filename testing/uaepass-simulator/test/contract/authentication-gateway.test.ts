import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityProviderOrigin, providerOrigin } from '../../src/index.js';
import { basicCredentials } from '../../src/shared/http.js';
import { auth, setup, uuid } from '../support/contract.js';
import { staging } from '../support/fixtures.js';

const logoutPath = '/trustedx-authserver/digitalid-idp/logout';
const signedOutPath = '/trustedx-authserver/digitalid-idp/loggedOut.xhtml';

test('authentication routes reproduce staging’s rejection on the other provider hostname', async () => {
  const harness = setup();
  const wire = staging.authenticationAlternateHosts;
  for (const [origin, cases, title, pragma] of [
    [providerOrigin, wire.onGateway, wire.deniedTitle, null],
    [identityProviderOrigin, wire.onIdentity, wire.deniedTitle, null],
    [providerOrigin, wire.waitingPagesOnGateway, wire.forbiddenTitle, wire.forbiddenPragma],
  ] as const) {
    for (const [path, method] of cases) {
      assert.ok(path && method);
      const target = new URL(path, origin);
      if (/\/authorize\/?$/.test(path)) target.search = harness.client.authorize('synthetic-host-check').search;
      if (path === '/idshub/logout') {
        target.search = harness.client.logout().search;
        target.searchParams.set('state', 'synthetic-host-check');
      }
      const fields: Record<string, string> = path.endsWith('/token')
        ? { grant_type: 'authorization_code', code: 'synthetic-unissued', redirect_uri: auth.redirectUri }
        : { token: 'synthetic-unissued' };
      const response = await harness.send(target, { method, ...(method === 'POST' && { body: new URLSearchParams(fields) }) });
      const description = `${method} ${origin}${path}`;
      assert.equal(response.status, wire.status, description);
      assert.equal(response.headers.get('Content-Type'), wire.contentType, description);
      assert.equal(response.headers.get('Pragma'), pragma, description);
      for (const name of ['Location', 'Allow', 'WWW-Authenticate', 'Cache-Control', 'Set-Cookie', 'Vary']) {
        assert.equal(response.headers.get(name), null, `${description} ${name}`);
      }
      const body = await response.text();
      if (method === 'HEAD') assert.equal(body, '', description);
      else assert.ok(body.includes(`<title>${title}</title>`), description);
    }
  }
});

test('the observed authentication endpoints accept a single trailing slash without redirecting to the unsuffixed path', async () => {
  const harness = setup();
  const wire = staging.authenticationTrailingSlashRoutes;
  for (const [origin, cases] of [[providerOrigin, wire.gateway], [identityProviderOrigin, wire.identity]] as const) {
    for (const [path, method, status] of cases as [string, string, number][]) {
      const plain = await harness.send(new URL(path, origin), { method });
      const slash = await harness.send(new URL(path + '/', origin), { method });
      assert.equal(plain.status, status, path);
      assert.equal(slash.status, status, path);
      for (const header of ['Content-Type', 'Allow', 'WWW-Authenticate', 'Cache-Control', 'Pragma', 'Set-Cookie']) {
        assert.equal(slash.headers.get(header), plain.headers.get(header), `${path} ${header}`);
      }
      const destinations = [plain, slash].map(response => {
        const location = response.headers.get('Location');
        return location && new URL(location, origin).pathname;
      });
      assert.equal(destinations[1], destinations[0], path);
      const bodies = await Promise.all([plain.text(), slash.text()]);
      if (path === '/oauth2/introspect') {
        assert.deepEqual(Object.keys(JSON.parse(bodies[1]!)), Object.keys(JSON.parse(bodies[0]!)));
      } else {
        assert.equal(bodies[1], bodies[0], path);
      }
    }
  }

  const request = harness.client.authorize('synthetic-slash');
  request.pathname += '/';
  const started = await harness.send(request);
  const identity = new URL(started.headers.get('Location')!);
  assert.equal(started.status, 302);
  assert.equal(identity.pathname, '/oauth2/authorize');
  assert.equal(identity.searchParams.get('redirect_uri'), auth.redirectUri);
  assert.equal(identity.searchParams.get('state'), 'synthetic-slash');
  identity.pathname += '/';
  const opened = await harness.send(identity);
  const login = new URL(opened.headers.get('Location')!);
  assert.equal(opened.status, 302);
  assert.equal(login.pathname, '/authenticationendpoint/login.do');
  assert.equal(login.searchParams.get('redirect_uri'), auth.redirectUri);
  assert.equal(login.searchParams.get('state'), 'synthetic-slash');

  const logout = harness.client.logout();
  logout.pathname += '/';
  logout.searchParams.set('state', 'synthetic-slash');
  const logoutEntry = await harness.send(logout);
  const commonAuth = new URL(logoutEntry.headers.get('Location')!);
  assert.equal(logoutEntry.status, 302);
  assert.equal(commonAuth.pathname, '/commonauth');
  const nested = new URL(commonAuth.searchParams.get('commonAuthCallerPath')!);
  assert.equal(nested.searchParams.get('redirect_uri'), auth.logoutRedirectUri);
  assert.equal(nested.searchParams.get('state'), 'synthetic-slash');

  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  for (const path of [providerOrigin + '/idshub/introspect/', identityProviderOrigin + '/oauth2/introspect/']) {
    const response = await harness.send(path, {
      method: 'POST', headers, body: new URLSearchParams({ token: 'synthetic-unissued' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { active: false });
  }
  for (const path of [providerOrigin + '/idshub/token/', identityProviderOrigin + '/oauth2/token/']) {
    const response = await harness.send(path, {
      method: 'POST', headers, body: new URLSearchParams({
        grant_type: 'authorization_code', code: 'synthetic-unissued', redirect_uri: auth.redirectUri,
      }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: 'invalid_grant', error_description: 'Invalid authorization code received from token request',
    });
  }
});

test('browser pages and terminal logout return their staged errors for a trailing slash', async () => {
  const harness = setup();
  const { missingBrowserPages, terminalLogoutErrors } = staging.authenticationTrailingSlashRoutes;
  for (const path of missingBrowserPages) {
    const target = new URL(path, identityProviderOrigin);
    const missing = await harness.send(target);
    assert.equal(missing.status, 404, path);
    assert.equal(missing.headers.get('Content-Type'), 'text/html;charset=UTF-8');
    assert.equal(missing.headers.get('Cache-Control'), null);
    assert.equal(missing.headers.get('Location'), null);
    assert.match(await missing.text(), /<title>UAE PASS<\/title>/);
    assert.match(missing.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  }
  const missingLogin = new URL('/authenticationendpoint/login.do/', identityProviderOrigin);
  const head = await harness.send(missingLogin, { method: 'HEAD' });
  assert.equal(head.status, 404);
  assert.equal(await head.text(), '');
  const pageCookie = head.headers.getSetCookie()[0]!.split(';', 1)[0]!;
  const reusedPage = await harness.send(missingLogin, { headers: { Cookie: pageCookie } });
  assert.equal(reusedPage.status, 404);
  assert.deepEqual(reusedPage.headers.getSetCookie(), []);

  const allow = 'OPTIONS, GET, HEAD, POST';
  for (const path of terminalLogoutErrors) {
    for (const [method, status] of [['GET', 400], ['HEAD', 400], ['POST', 400], ['OPTIONS', 200], ['PUT', 405]] as const) {
      const response = await harness.send(path, { method });
      assert.equal(response.status, status, path);
      assert.equal(response.headers.get('Allow'), status === 400 ? null : allow);
      assert.equal(response.headers.get('Content-Type'), status === 200 ? null : 'text/html;charset=utf-8');
      assert.equal(response.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');
      assert.equal(response.headers.get('Pragma'), 'no-cache');
      assert.equal(response.headers.get('Expires'), new Date(harness.now()).toUTCString());
      assert.equal(response.headers.get('Location'), null);
      assert.match(response.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/trustedx-authserver\/digitalid-idp\/; Secure; HttpOnly; SameSite=None$/);
      assert.equal((await response.text()) === '', status !== 405);
    }
  }
  const confirmation = await harness.send(signedOutPath);
  const cookie = confirmation.headers.getSetCookie()[0]!.split(';', 1)[0]!;
  const malformed = await harness.send(logoutPath + '/', { headers: { Cookie: cookie } });
  assert.equal(malformed.status, 400);
  assert.deepEqual(malformed.headers.getSetCookie(), []);
});

test('identity discovery and JWKS negotiate the observed JSON Accept ranges', async () => {
  const harness = setup();
  const { supported, unsupported } = staging.identityJsonAccept;
  const discovery = '/oauth2/token/.well-known/openid-configuration';
  const legacy = '/oauth2/oidcdiscovery/.well-known/openid-configuration';
  const jwks = '/oauth2/jwks';
  const send = (path: string, accept: string, method = 'GET') =>
    harness.send(new URL(path, identityProviderOrigin), { method, headers: { Accept: accept } });
  for (const [accept, contentType] of Object.entries(supported)) {
    const response = await send(discovery, accept);
    assert.equal(response.status, 200, accept);
    assert.deepEqual([...response.headers], [['content-type', contentType]], accept);
    const metadata = await response.json() as { issuer: unknown };
    assert.equal(metadata.issuer, identityProviderOrigin + ':443/oauth2/token');
  }
  for (const accept of unsupported) {
    const response = await send(discovery, accept);
    assert.equal(response.status, 406, accept);
    assert.deepEqual([...response.headers], []);
    assert.equal(await response.text(), '');
  }
  for (const [path, method] of [[legacy, 'GET'], [jwks, 'GET'], [jwks, 'HEAD'], [discovery, 'HEAD']] as const) {
    const response = await send(path, 'application/xml', method);
    assert.equal(response.status, 406);
    assert.deepEqual([...response.headers], []);
    assert.equal(await response.text(), '');
  }
  const charset = 'application/json;charset=UTF-8';
  const head = await send(discovery, charset, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), charset);
  assert.equal(await head.text(), '');
  const keys = await send(jwks, charset);
  assert.equal(keys.status, 200);
  assert.equal(keys.headers.get('Content-Type'), charset);
  assert.ok(Array.isArray((await keys.json() as { keys: unknown }).keys));
  const legacyJson = await send(legacy, 'application/*');
  assert.equal(legacyJson.status, 200);
  assert.equal(legacyJson.headers.get('Content-Type'), 'application/json');

  for (const [method, status] of [['OPTIONS', 200], ['POST', 405], ['PUT', 405]] as const) {
    const response = await send(discovery, 'application/xml', method);
    assert.equal(response.status, status);
    assert.deepEqual([...response.headers], [['allow', 'POST,GET,OPTIONS,HEAD']]);
    assert.equal(await response.text(), '');
  }
});

test('authentication preflights match the identity and gateway headers for registered browser origins', async () => {
  const harness = setup();
  const origin = new URL(auth.redirectUri).origin;
  const contract = staging.authenticationBrowserOrigins;
  for (const [path, method] of contract.identity.preflight) {
    const url = new URL(path!, identityProviderOrigin);
    const requestedHeaders = method === 'POST' ? 'authorization,content-type' : 'authorization';
    for (const requested of [undefined, requestedHeaders]) {
      const response = await harness.send(url, { method: 'OPTIONS', headers: {
        Origin: origin, 'Access-Control-Request-Method': method!,
        ...(requested && { 'Access-Control-Request-Headers': requested }),
      } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
      assert.equal(response.headers.get('Access-Control-Allow-Methods'), contract.identity.methods);
      assert.equal(response.headers.get('Access-Control-Allow-Headers'), requested ?? null);
      assert.equal(response.headers.get('Vary'), 'Origin');
      assert.equal(response.headers.get('Allow'), null);
      assert.equal(await response.text(), '');
    }
    const originOnly = await harness.send(url, { method: 'OPTIONS', headers: { Origin: origin } });
    const bare = await harness.send(url, { method: 'OPTIONS' });
    assert.equal(originOnly.headers.get('Allow'), bare.headers.get('Allow'));
    assert.equal(originOnly.headers.get('Access-Control-Allow-Origin'), contract.identity.ordinaryAllowOrigin);
    assert.equal(originOnly.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(originOnly.headers.get('Vary'), null);
    const unregistered = await harness.send(url, { method: 'OPTIONS', headers: {
      Origin: 'http://localhost:9021', 'Access-Control-Request-Method': method!,
    } });
    assert.equal(unregistered.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(unregistered.headers.get('Access-Control-Allow-Credentials'), null);
  }
  for (const [path, method, status, echoes] of contract.gateway) {
    const url = new URL(String(path), providerOrigin);
    const requestedHeaders = method === 'POST' ? 'authorization,content-type' : 'authorization';
    const response = await harness.send(url, { method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': String(method), 'Access-Control-Request-Headers': requestedHeaders,
    } });
    const bare = await harness.send(url, { method: 'OPTIONS' });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Origin'), echoes ? origin : null);
    assert.equal(response.headers.get('Access-Control-Request-Method'), echoes ? method : null);
    assert.equal(response.headers.get('Access-Control-Request-Headers'), echoes ? requestedHeaders : null);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(await response.text(), await bare.text());
  }
});

test('ordinary identity responses use the observed wildcard for registered browser origins', async () => {
  const harness = setup();
  const origin = new URL(auth.redirectUri).origin;
  const { ordinaryAllowOrigin } = staging.authenticationBrowserOrigins.identity;
  const headers = { Origin: origin };
  for (const [path, method, status, cors, vary] of [
    ['/oauth2/jwks', 'GET', 200, true, null],
    ['/oauth2/token/.well-known/openid-configuration', 'GET', 200, true, null],
    ['/authenticationendpoint/login.do', 'GET', 200, true, 'accept-encoding'],
    ['/oauth2/userinfo', 'GET', 400, true, null],
    ['/oauth2/token', 'POST', 415, true, null],
    ['/oauth2/introspect', 'POST', 401, false, null],
  ] as const) {
    const response = await harness.send(identityProviderOrigin + path, { method, headers });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), cors ? ordinaryAllowOrigin : null);
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), cors ? 'true' : null);
    assert.equal(response.headers.get('Vary'), vary);
  }
  for (const [path, method, jsonStatus] of [
    ['/oauth2/token/.well-known/openid-configuration', 'GET', 200],
    ['/oauth2/oidcdiscovery/.well-known/openid-configuration', 'GET', 200],
    ['/oauth2/jwks', 'GET', 200],
    ['/oauth2/token', 'POST', 400],
  ] as const) {
    const url = identityProviderOrigin + path;
    for (const [accept, status, contentType] of [
      ['application/xml', 406, null], ['application/json; charset=UTF-8', jsonStatus, 'application/json;charset=UTF-8'],
    ] as const) {
      const response = await harness.send(url, {
        method, headers: { ...headers, Accept: accept },
        ...(method === 'POST' && { body: new URLSearchParams({ grant_type: 'synthetic-test-grant' }) }),
      });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('Content-Type'), contentType);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), ordinaryAllowOrigin);
      assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
      assert.equal(response.headers.get('Vary'), null);
      if (status === 406) assert.equal(await response.text(), '');
    }
    const preflight = await harness.send(url, { method: 'OPTIONS', headers: {
      ...headers, Accept: 'application/xml', 'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': 'accept,content-type',
    } });
    assert.equal(preflight.status, 200);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'accept,content-type');
    assert.equal(preflight.headers.get('Vary'), 'Origin');
  }
  const introspection = await harness.send(identityProviderOrigin + '/oauth2/introspect', {
    method: 'POST', headers: { ...headers, Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
    body: new URLSearchParams({ token: 'synthetic-unissued-token' }),
  });
  assert.equal(introspection.status, 200);
  assert.equal(introspection.headers.get('Access-Control-Allow-Origin'), ordinaryAllowOrigin);
  assert.equal(introspection.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.deepEqual(await introspection.json(), { active: false });
  const profile = await harness.send(providerOrigin + '/idshub/userinfo', { headers });
  assert.equal(profile.status, 204);
  assert.equal(profile.headers.get('Origin'), origin);
  assert.equal(profile.headers.get('Access-Control-Allow-Origin'), null);
});

test('identity charset errors precede ordinary routing and preserve successful browser preflights', async () => {
  const harness = setup();
  const origin = new URL(auth.redirectUri).origin;
  const form = 'application/x-www-form-urlencoded';
  const unknownCharset = { 'Content-Type': form + '; charset=synthetic-unknown' };
  const corsRoutes = ['/oauth2/authorize', '/oauth2/token', '/oauth2/userinfo', '/oauth2/jwks'];

  for (const path of [
    ...corsRoutes, '/oauth2/token/.well-known/openid-configuration', '/oauth2/oidcdiscovery/.well-known/openid-configuration',
  ]) {
    const result = await harness.send(identityProviderOrigin + path, { headers: unknownCharset });
    assert.equal(result.status, 500);
    assert.equal(result.headers.get('Content-Type'), 'text/html;charset=utf-8');
    assert.equal(result.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(result.headers.get('Location'), null);
  }

  for (const path of corsRoutes) {
    const url = identityProviderOrigin + path;
    const failure = await harness.send(url, { headers: { ...unknownCharset, Origin: origin } });
    assert.equal(failure.status, 500);
    assert.equal(failure.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(failure.headers.get('Access-Control-Allow-Credentials'), 'true');
    const preflight = await harness.send(url, { method: 'OPTIONS', headers: {
      ...unknownCharset, Origin: origin, 'Access-Control-Request-Method': 'POST',
    } });
    assert.equal(preflight.status, 200);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(preflight.headers.get('Vary'), 'Origin');
    assert.equal(preflight.headers.get('Allow'), null);
  }

  for (const path of ['/oauth2/token', '/oauth2/introspect', '/oauth2/userinfo']) {
    const result = await harness.send(identityProviderOrigin + path, { method: 'OPTIONS', headers: {
      'Content-Type': form + '; charset=', Origin: origin,
    } });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(result.headers.get('Allow'), 'POST,GET,OPTIONS,HEAD');
    assert.equal(await result.text(), '');
  }
  for (const [path, status] of [
    ['/oidc/logout', 302], ['/logincontext', 200], ['/authenticationendpoint/login.do', 200],
  ] as const) {
    const result = await harness.send(identityProviderOrigin + path, { headers: unknownCharset });
    assert.equal(result.status, status);
  }
});

test('initial sign-in and logout redirects have the staging headers and error query order', async () => {
  const harness = setup();
  async function initialRedirect(response: Response) {
    assert.equal(response.status, 302);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    return new URL(response.headers.get('Location')!);
  }
  const start = harness.client.authorize('initial-redirect-state');
  const identity = await initialRedirect(await harness.send(start));
  const login = await initialRedirect(await harness.send(identity));
  assert.equal(login.pathname, '/authenticationendpoint/login.do');

  identity.searchParams.set('client_id', 'unregistered-client');
  const error = await initialRedirect(await harness.send(identity));
  assert.deepEqual([...error.searchParams.keys()], ['oauthErrorCode', 'oauthErrorMsg', 'crId']);
  assert.match(error.searchParams.get('crId') ?? '', uuid);

  identity.searchParams.set('client_id', auth.clientId);
  identity.searchParams.set('acr_values', 'urn:synthetic:unknown');
  const retry = await initialRedirect(await harness.send(identity));
  assert.deepEqual([...retry.searchParams.keys()], ['sp', 'tenantDomain', 'authFlowId']);
  assert.match(retry.searchParams.get('authFlowId') ?? '', uuid);

  const logout = await initialRedirect(await harness.send('/idshub/logout'));
  assert.deepEqual([...logout.searchParams.keys()], ['commonAuthLogout', 'type', 'commonAuthCallerPath']);
});

test('authorization and logout gateway methods match the staged redirects and rejections', async () => {
  const harness = setup();
  const { allow, optionsContentType, rejected } = staging.authenticationGatewayMethods;
  for (const [path, next] of [
    ['/idshub/authorize', null],
    ['/idshub/authorize?client_id=' + auth.clientId, '/oauth2/authorize'],
    ['/idshub/logout', '/commonauth'],
    ['/idshub/logout?redirect_uri=' + encodeURIComponent(auth.logoutRedirectUri), '/commonauth'],
  ] as const) {
    const get = await harness.send(path);
    const head = await harness.send(path, { method: 'HEAD' });
    assert.equal(head.status, next ? 302 : 400);
    assert.equal(head.status, get.status);
    assert.deepEqual([...head.headers], [...get.headers]);
    const location = head.headers.get('Location');
    assert.equal(location && new URL(location).pathname, next);
    assert.equal(await head.text(), '');
    const options = await harness.send(path, { method: 'OPTIONS' });
    assert.equal(options.status, 200);
    assert.deepEqual([...options.headers], [['allow', allow], ['content-type', optionsContentType]]);
    assert.equal(await options.text(), allow);
    for (const method of rejected) {
      const response = await harness.send(path, { method });
      assert.equal(response.status, 405);
      assert.deepEqual([...response.headers], [['allow', allow]]);
      assert.equal(await response.text(), '');
    }
  }
});

test('anonymous common authentication requests follow the observed retry and method responses', async () => {
  const harness = setup();
  const url = identityProviderOrigin + '/commonauth';
  for (const request of [
    new Request(url),
    new Request(url, { method: 'HEAD' }),
    new Request(url, { method: 'POST', body: new URLSearchParams() }),
    new Request(url, { method: 'POST', body: new URLSearchParams({ sessionDataKey: 'synthetic-unissued' }) }),
    new Request(url, { method: 'POST', body: new URLSearchParams([
      ['sessionDataKey', 'synthetic-unissued'], ['sessionDataKey', ''],
    ]) }),
    new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"sessionDataKey":"synthetic-unissued"}' }),
  ]) {
    const response = await harness.send(request);
    assert.equal(response.status, 302);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    const retry = new URL(response.headers.get('location')!);
    assert.equal(retry.pathname, '/authenticationendpoint/retry.do');
    assert.deepEqual([...retry.searchParams.keys()], ['status', 'statusMsg', 'crId']);
    assert.equal(retry.searchParams.get('status'), 'authentication.context.null');
    assert.equal(retry.searchParams.get('statusMsg'), 'authentication.context.null.description');
    assert.match(retry.searchParams.get('crId') ?? '', uuid);
    const landing = await harness.send(retry);
    assert.equal(landing.status, 200);
    assert.equal(landing.headers.get('Content-Type'), 'text/html;charset=UTF-8');
    assert.equal(landing.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
    assert.match(landing.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  }
  const noCaller = await harness.send(url + '?commonAuthLogout=true&type=oauth2');
  assert.equal(noCaller.status, 302);
  const retry = new URL(noCaller.headers.get('location')!);
  assert.equal(retry.pathname, '/authenticationendpoint/retry.do');
  assert.deepEqual([...retry.searchParams.keys()], ['sp', 'tenantDomain', 'authFlowId']);
  assert.equal(retry.searchParams.get('sp'), '');
  assert.equal(retry.searchParams.get('tenantDomain'), 'carbon.super');
  assert.match(retry.searchParams.get('authFlowId') ?? '', uuid);
  const options = await harness.send(url, { method: 'OPTIONS' });
  assert.equal(options.status, 200);
  assert.deepEqual([...options.headers], [['allow', 'GET, POST, HEAD, OPTIONS']]);
  assert.equal(await options.text(), '');
  const unsupported = await harness.send(url, { method: 'PUT' });
  assert.equal(unsupported.status, 405);
  assert.deepEqual([...unsupported.headers.keys()], ['set-cookie']);
  assert.match(unsupported.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/; Secure; HttpOnly$/);
  assert.equal(await unsupported.text(), '');
});

test('common-auth accepts logout fields from query or form and prefers query when they conflict', async () => {
  const harness = setup();
  const url = identityProviderOrigin + '/commonauth';
  const caller = providerOrigin + logoutPath;
  const fields = { commonAuthLogout: 'true', commonAuthCallerPath: caller, type: 'oauth2' };
  for (const [method, query, body] of [
    ['HEAD', new URLSearchParams(fields), undefined],
    ['POST', new URLSearchParams(fields), undefined],
    ['POST', new URLSearchParams(), new URLSearchParams(fields)],
    ['POST', new URLSearchParams(fields), new URLSearchParams({ commonAuthLogout: 'false' })],
    ['GET', new URLSearchParams([...Object.entries(fields), ['commonAuthLogout', 'false']]), undefined],
    ['GET', new URLSearchParams({ ...fields, type: 'synthetic', commonAuthLogout: 'TRUE' }), undefined],
  ] as const) {
    const response = await harness.send(url + '?' + query, { method, ...(body && { body }) });
    assert.equal(response.status, 302);
    assert.deepEqual([...response.headers], [['location', caller]]);
    assert.equal(await response.text(), '');
  }

  const emptyCaller = await harness.send(url + '?' + new URLSearchParams({ ...fields, commonAuthCallerPath: '' }));
  assert.equal(emptyCaller.status, 302);
  assert.equal(emptyCaller.headers.get('Location'), identityProviderOrigin + '/');
  const untyped = new URLSearchParams(fields);
  untyped.delete('type');
  const missingType = await harness.send(url + '?' + untyped);
  assert.equal(missingType.status, 302);
  assert.equal(new URL(missingType.headers.get('Location')!).searchParams.get('status'), 'authentication.context.null');

  const conflict = await harness.send(url + '?type=oauth2&commonAuthLogout=false', { method: 'POST', body: new URLSearchParams(fields) });
  assert.equal(conflict.status, 500);
  assert.equal(conflict.headers.get('Content-Type'), 'text/html;charset=UTF-8');
  assert.match(await conflict.text(), /HTTP Status 500/);
  const diagnostic = new URL(conflict.headers.get('Location')!);
  assert.equal(diagnostic.pathname, '/authenticationendpoint/retry.do');
  assert.deepEqual([...diagnostic.searchParams.keys()], ['crId']);
  assert.match(diagnostic.searchParams.get('crId') ?? '', uuid);
});

test('logout without a callback lands on the provider page, and registered callbacks stay exact', async () => {
  const harness = setup();
  function checkHeaders(response: Response) {
    assert.equal(response.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');
    assert.equal(response.headers.get('Pragma'), 'no-cache');
    assert.equal(response.headers.get('Expires'), new Date(harness.now()).toUTCString());
    assert.match(response.headers.get('Set-Cookie') ?? '',
      /^JSESSIONID=[^;]+; Path=\/trustedx-authserver\/digitalid-idp\/; Secure; HttpOnly; SameSite=None$/);
  }
  for (const query of ['', '?redirect_uri=']) {
    const fallback = await harness.send(logoutPath + query);
    assert.equal(fallback.status, 302);
    assert.equal(fallback.headers.get('Location'), signedOutPath);
    assert.equal(await fallback.text(), '');
    checkHeaders(fallback);
  }
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'OPTIONS']) {
    const landing = await harness.send(signedOutPath + '?ui_locales=ar', { method });
    assert.equal(landing.status, 200);
    assert.equal(landing.headers.get('Content-Type'), 'text/html;charset=UTF-8');
    checkHeaders(landing);
    const body = await landing.text();
    if (method === 'HEAD') assert.equal(body, '');
    else assert.match(body, /lang="en"[\s\S]*<title>UAE PASS<\/title>[\s\S]*Your session has been correctly finished\.[\s\S]*Powered by UAE PASS/);
  }
  const destination = await harness.send(logoutPath + '?' + new URLSearchParams({
    redirect_uri: auth.logoutRedirectUri, state: 'not-on-the-final-url',
  }));
  assert.equal(destination.status, 302);
  assert.equal(destination.headers.get('Location'), auth.logoutRedirectUri);
  checkHeaders(destination);
  const mismatch = await harness.send(logoutPath + '?' + new URLSearchParams({ redirect_uri: auth.logoutRedirectUri + 'wrong' }));
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.headers.get('Location'), null);
});

test('the terminal logout confirmation chooses the staging HTML or XHTML media type', async () => {
  const harness = setup();
  for (const [accept, contentType] of Object.entries(staging.browserLogout.confirmationContentTypes)) {
    const response = await harness.send(signedOutPath, { headers: { Accept: accept } });
    assert.equal(response.status, 200, accept);
    assert.equal(response.headers.get('Content-Type'), contentType, accept);
    assert.equal(response.headers.get('Vary'), null);
    assert.equal(response.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');
    assert.match(await response.text(), /Your session has been correctly finished\./);
  }
  for (const method of ['POST', 'OPTIONS']) {
    const response = await harness.send(signedOutPath, { method, headers: { Accept: 'application/xml' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'application/xhtml+xml;charset=UTF-8');
    assert.match(await response.text(), /Your session has been correctly finished\./);
  }
});

test('terminal logout selects the first query or form callback and returns the observed method responses', async () => {
  const harness = setup();
  const other = auth.logoutRedirectUri + '?state=synthetic-second';
  const fields = (first: string, second?: string) => {
    const params = new URLSearchParams({ redirect_uri: first });
    if (second !== undefined) params.append('redirect_uri', second);
    return params;
  };
  for (const [method, query, body, expected] of [
    ['GET', fields(auth.logoutRedirectUri, other), undefined, auth.logoutRedirectUri],
    ['GET', fields('', auth.logoutRedirectUri), undefined, signedOutPath],
    ['HEAD', fields(auth.logoutRedirectUri), undefined, auth.logoutRedirectUri],
    ['POST', new URLSearchParams(), fields(auth.logoutRedirectUri), auth.logoutRedirectUri],
    ['POST', new URLSearchParams(), fields(auth.logoutRedirectUri, other), auth.logoutRedirectUri],
    ['POST', new URLSearchParams(), fields('', other), signedOutPath],
    ['POST', fields(auth.logoutRedirectUri), fields(other), auth.logoutRedirectUri],
    ['POST', fields(''), fields(auth.logoutRedirectUri), signedOutPath],
    ['POST', new URLSearchParams(), JSON.stringify({ redirect_uri: auth.logoutRedirectUri }), signedOutPath],
  ] as const) {
    const response = await harness.send(logoutPath + '?' + query, {
      method, ...(body !== undefined && { body }), ...(typeof body === 'string' && { headers: { 'Content-Type': 'application/json' } }),
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('Location'), expected);
    assert.equal(await response.text(), '');
  }
  const { recognized, ignored } = staging.browserLogout.terminalFormMedia;
  const body = new TextEncoder().encode(fields(auth.logoutRedirectUri).toString());
  const multipart = new FormData();
  multipart.set('redirect_uri', auth.logoutRedirectUri);
  for (const [type, expected] of [
    ...recognized.map(value => [value, auth.logoutRedirectUri] as const),
    ...ignored.map(value => [value, signedOutPath] as const),
  ]) {
    const response = await harness.send(logoutPath, { method: 'POST', body, ...(type && { headers: { 'Content-Type': type } }) });
    assert.equal(response.status, 302, type ?? '(no Content-Type)');
    assert.equal(response.headers.get('Location'), expected);
    assert.equal(await response.text(), '');
  }
  const multipartResponse = await harness.send(logoutPath, { method: 'POST', body: multipart });
  assert.equal(multipartResponse.status, 302);
  assert.equal(multipartResponse.headers.get('Location'), signedOutPath);
  const allowed = 'HEAD, POST, GET, OPTIONS';
  for (const method of ['OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
    const response = await harness.send(logoutPath, { method });
    assert.equal(response.status, method === 'OPTIONS' ? 200 : 405);
    assert.equal(response.headers.get('Allow'), allowed);
    assert.equal(response.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');
    assert.equal(response.headers.get('Pragma'), 'no-cache');
    assert.equal(response.headers.get('Expires'), new Date(harness.now()).toUTCString());
    assert.match(response.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/trustedx-authserver\/digitalid-idp\/; Secure; HttpOnly; SameSite=None$/);
    if (method === 'OPTIONS') {
      assert.equal(response.headers.get('Content-Type'), 'text/plain;charset=UTF-8');
      assert.equal(await response.text(), allowed);
    } else {
      assert.equal(response.headers.get('Content-Type'), 'application/json');
      assert.deepEqual(await response.json(), { error: 'NotAllowedException' });
    }
  }
});

test('terminal logout reuses active page cookies and replaces ended or expired cookies', async () => {
  const { cookieAttributes, observedRetainedIdleSeconds, observedReplacedIdleSeconds, sequences } = staging.browserLogout.terminalSession;
  const terminal = logoutPath + '?' + new URLSearchParams({ redirect_uri: auth.logoutRedirectUri });

  function issuedCookie(response: Response) {
    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    const [cookie, ...attributes] = cookies[0]!.split('; ');
    assert.ok(cookie);
    assert.match(cookie, /^JSESSIONID=[^;]+$/);
    assert.deepEqual(attributes, cookieAttributes);
    return cookie;
  }

  for (const { startMethod, startStatus, startEndsSession, logoutMethod, landingMethod } of sequences) {
    const harness = setup();
    async function send(path: string, method: string, cookie?: string) {
      const response = await harness.send(path, { method, ...(cookie && { headers: { Cookie: cookie } }) });
      assert.equal(response.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');
      assert.equal(response.headers.get('Pragma'), 'no-cache');
      assert.equal(response.headers.get('Expires'), new Date(harness.now()).toUTCString());
      return response;
    }

    const initial = await send(logoutPath, startMethod);
    assert.equal(initial.status, startStatus);
    const initialCookie = issuedCookie(initial);
    const attended = await send(signedOutPath, 'GET', initialCookie);
    assert.equal(attended.status, 200);
    let activeCookie = initialCookie;
    if (startEndsSession) {
      activeCookie = issuedCookie(attended);
      assert.notEqual(activeCookie, initialCookie);
    } else {
      assert.deepEqual(attended.headers.getSetCookie(), []);
    }
    const repeated = await send(signedOutPath, 'GET', activeCookie);
    assert.equal(repeated.status, 200);
    assert.deepEqual(repeated.headers.getSetCookie(), []);

    const ended = await send(terminal, logoutMethod, activeCookie);
    assert.equal(ended.status, 302);
    assert.equal(ended.headers.get('Location'), auth.logoutRedirectUri);
    assert.deepEqual(ended.headers.getSetCookie(), []);
    const landing = await send(signedOutPath, landingMethod, activeCookie);
    assert.equal(landing.status, 200);
    assert.notEqual(issuedCookie(landing), activeCookie);
    if (landingMethod === 'HEAD') assert.equal(await landing.text(), '');
  }

  for (const seconds of [...observedRetainedIdleSeconds, ...observedReplacedIdleSeconds]) {
    const harness = setup();
    const unissued = 'JSESSIONID=synthetic-unissued-session';
    const landing = await harness.send(signedOutPath, { headers: { Cookie: unissued } });
    assert.equal(landing.status, 200);
    const activeCookie = issuedCookie(landing);
    assert.notEqual(activeCookie, unissued);
    harness.advance(seconds * 1000);
    const reloaded = await harness.send(signedOutPath, { headers: { Cookie: activeCookie } });
    assert.equal(reloaded.status, 200);
    if (observedReplacedIdleSeconds.includes(seconds)) {
      assert.notEqual(issuedCookie(reloaded), activeCookie);
    } else {
      assert.deepEqual(reloaded.headers.getSetCookie(), []);
    }
  }

  const harness = setup();
  const initialCookie = issuedCookie(await harness.send(signedOutPath));
  const reload = () => harness.send(signedOutPath, { headers: { Cookie: initialCookie } });
  harness.advance(30 * 60 * 1000 - 1);
  assert.deepEqual((await reload()).headers.getSetCookie(), []);
  harness.advance(1);
  assert.notEqual(issuedCookie(await reload()), initialCookie);
});

test('logout returns to either exact registered callback scheme', async () => {
  const alternate = new URL(auth.logoutRedirectUri);
  alternate.protocol = 'https:';
  const harness = setup({ additionalCallbacks: { logout: [alternate.href] } });
  for (const redirectUri of [auth.logoutRedirectUri, alternate.href]) {
    const entry = new URL('/idshub/logout', providerOrigin);
    entry.searchParams.set('redirect_uri', redirectUri);
    let target = entry;
    for (const path of ['/commonauth', logoutPath, new URL(redirectUri).pathname]) {
      const response = await harness.send(target);
      assert.equal(response.status, 302);
      target = new URL(response.headers.get('Location')!, target);
      assert.equal(target.pathname, path);
    }
    assert.equal(target.href, redirectUri);
  }
});

test('the logout gateway forwards the first repeated field, including a blank callback', async () => {
  const registered = new URL(auth.logoutRedirectUri);
  const withState = new URL(registered);
  withState.searchParams.set('state', 'nested-first');
  const harness = setup({ additionalCallbacks: { logout: [withState.href] } });
  for (const [first, second, final] of [
    [registered.href, withState.href, registered.href],
    [withState.href, registered.href, withState.href],
    ['', registered.href, signedOutPath],
    [registered.href + 'unregistered', registered.href, null],
  ] as const) {
    const input = new URLSearchParams([
      ['state', 'outer-first'], ['ui_locales', 'ar'], ['redirect_uri', first],
      ['state', 'outer-second'], ['redirect_uri', second], ['note', 'synthetic-demo'],
    ]);
    const entry = await harness.send('/idshub/logout?' + input);
    assert.equal(entry.status, 302);
    const common = new URL(entry.headers.get('Location')!);
    const caller = new URL(common.searchParams.get('commonAuthCallerPath')!);
    assert.deepEqual([...caller.searchParams], [
      ['note', 'synthetic-demo'], ['ui_locales', 'ar'], ['state', 'outer-first'], ['redirect_uri', first],
    ]);
    const forwarded = await harness.send(common);
    assert.equal(forwarded.status, 302);
    assert.equal(forwarded.headers.get('Location'), caller.href);
    const finished = await harness.send(caller);
    assert.equal(finished.status, final ? 302 : 400);
    assert.equal(finished.headers.get('Location'), final);
  }
});

test('logout preserves plain state embedded in the registered callback URL', async () => {
  const redirect = new URL(auth.logoutRedirectUri);
  redirect.searchParams.set('state', 'plain-logout-state');
  const harness = setup({ auth: { ...auth, logoutRedirectUri: redirect.href } });
  let response = await harness.send('/idshub/logout?' + new URLSearchParams({
    redirect_uri: redirect.href, state: 'top-level-state',
  }));
  for (const next of ['/commonauth', logoutPath]) {
    assert.equal(response.status, 302);
    assert.deepEqual([...response.headers.keys()], ['location']);
    const location = response.headers.get('Location');
    assert.ok(location);
    assert.equal(new URL(location).pathname, next);
    response = await harness.send(location);
  }
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), redirect.href);
});

test('standard logout preserves the exact registered callback query for the staging samples', async () => {
  for (const { query, stagingReturnQuery } of staging.browserLogout.callbackQueries) {
    const redirectUri = auth.logoutRedirectUri + '?' + query;
    const harness = setup({ auth: { ...auth, logoutRedirectUri: redirectUri } });
    const entry = await harness.send('/idshub/logout?' + new URLSearchParams({ redirect_uri: redirectUri, state: 'outer-synthetic' }));
    assert.equal(entry.status, 302);
    const common = new URL(entry.headers.get('Location')!);
    assert.equal(common.pathname, staging.browserLogout.identityLogout.path);
    const caller = new URL(common.searchParams.get('commonAuthCallerPath')!);
    assert.equal(caller.searchParams.get('redirect_uri'), redirectUri);
    const forwarded = await harness.send(common);
    assert.equal(forwarded.status, 302);
    assert.equal(forwarded.headers.get('Location'), caller.href);
    const finished = await harness.send(caller);
    assert.equal(finished.status, 302);
    assert.equal(finished.headers.get('Location'), redirectUri);
    assert.equal(finished.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate');

    if (stagingReturnQuery !== query) {
      caller.searchParams.set('redirect_uri', auth.logoutRedirectUri + '?' + stagingReturnQuery);
      const rewritten = await harness.send(caller);
      assert.equal(rewritten.status, 400);
      assert.equal(rewritten.headers.get('Location'), null);
    }
  }
});

test('sign-in pages respond safely to an absent or unknown initial context', async () => {
  const harness = setup();
  const context = '11111111-2222-4333-8444-555555555555';
  for (const query of ['', '?sessionDataKey=' + context]) {
    for (const path of ['/authenticationendpoint/polling.jsp', '/authenticationendpoint/mobileWaiting.jsp']) {
      const waiting = await harness.send(identityProviderOrigin + path + query);
      assert.equal(waiting.status, 500);
      assert.equal(waiting.headers.get('Content-Type'), 'text/html;charset=UTF-8');
      assert.equal(waiting.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
      const html = await waiting.text();
      assert.match(html, /<title>UAE PASS<\/title>/);
      assert.doesNotMatch(html, /<form/);
    }
    const login = await harness.send(identityProviderOrigin + '/authenticationendpoint/login.do' + query);
    assert.equal(login.status, 200);
    assert.equal(login.headers.get('Content-Type'), 'text/html;charset=UTF-8');
    assert.equal(login.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
    const html = await login.text();
    const fields = [...html.matchAll(/<(?:input|button|select)\b[^>]*\bname="([^"]+)"/g)]
      .map((match) => match[1]).sort();
    assert.deepEqual(fields, ['basicPasswordForm-submitButton', 'iid', 'password', 'rememberme', 'sessionDataKey', 'tocommonauth', 'username']);
  }
});

test('identity pages and context APIs advertise and handle the observed methods', async () => {
  const harness = setup();
  const htmlType = 'text/html;charset=UTF-8';
  const contextType = 'application/json;charset=UTF-8';
  for (const [path, type, status, post, vary] of [
    ['/authenticationendpoint/login.do', htmlType, 200, 200, true],
    ['/authenticationendpoint/polling.jsp', htmlType, 500, 500, true],
    ['/authenticationendpoint/mobileWaiting.jsp', htmlType, 500, 500, true],
    ['/authenticationendpoint/retry.do', htmlType, 200, 200, false],
    ['/authenticationendpoint/oauth2_error.do', htmlType, 200, 200, false],
    ['/logincontext', contextType, 200, 200, false],
    ['/auth/trx/status', contextType, 200, 500, false],
  ] as const) {
    const contextPage = type === htmlType;
    const requestUrl = identityProviderOrigin + path;
    const methods = contextPage ? 'GET, HEAD, POST, OPTIONS' : 'GET, HEAD, POST, TRACE, OPTIONS';
    const cookie = contextPage ? /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/
      : /^JSESSIONID=[^;]+; Path=\/; Secure; HttpOnly$/;
    const options = await harness.send(requestUrl, { method: 'OPTIONS' });
    assert.equal(options.status, 200);
    assert.deepEqual([...options.headers], [['allow', methods]]);
    assert.equal(await options.text(), '');
    const put = await harness.send(requestUrl, { method: 'PUT' });
    assert.equal(put.status, 405);
    assert.equal(put.headers.get('Allow'), contextPage ? methods : null);
    assert.equal(put.headers.get('Content-Type'), contextPage ? htmlType : null);
    assert.match(put.headers.get('Set-Cookie') ?? '', cookie);
    assert.equal((await put.text()).length > 0, contextPage);

    for (const method of ['GET', 'HEAD', 'POST']) {
      const response = await harness.send(requestUrl, { method });
      const transactionPost = path === '/auth/trx/status' && method === 'POST';
      assert.equal(response.status, method === 'POST' ? post : status);
      assert.equal(response.headers.get('Content-Type'), transactionPost ? htmlType : type);
      assert.equal(response.headers.get('Cache-Control'), contextPage ? 'no-store, no-cache, must-revalidate, private' : null);
      assert.equal(response.headers.get('Vary'), vary ? 'accept-encoding' : null);
      if (contextPage || transactionPost) assert.match(response.headers.get('Set-Cookie') ?? '', cookie);
      else assert.equal(response.headers.get('Set-Cookie'), null);
      assert.equal((await response.text()).length > 0, method !== 'HEAD');
    }
  }
});

test('identity pages rotate or reuse their issued page-session cookies as Staging does', async () => {
  const harness = setup();
  for (const [path, renew] of [
    ['/authenticationendpoint/login.do', true],
    ['/authenticationendpoint/polling.jsp', true],
    ['/authenticationendpoint/mobileWaiting.jsp', true],
    ['/authenticationendpoint/retry.do', false],
    ['/authenticationendpoint/oauth2_error.do', false],
    ['/authenticationendpoint/oauth2_logout.do', false],
    ['/authenticationendpoint/oauth2_authz.do', false],
    ['/authenticationendpoint/oauth2_consent.do', false],
  ] as const) {
    const url = identityProviderOrigin + path;
    const initial = await harness.send(url);
    const cookie = initial.headers.getSetCookie()[0]?.split(';', 1)[0];
    assert.match(cookie ?? '', /^JSESSIONID=[^;]+$/);
    const repeated = await harness.send(url, { headers: { Cookie: cookie! } });
    assert.equal(repeated.status, initial.status);
    assert.equal(repeated.headers.has('Set-Cookie'), renew);
    if (renew) assert.notEqual(repeated.headers.getSetCookie()[0]?.split(';', 1)[0], cookie);
    const unissued = await harness.send(url, { headers: { Cookie: 'JSESSIONID=synthetic-unissued-context' } });
    assert.match(unissued.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  }
});

test('anonymous consent pages preserve the first supplied context and reject unissued submissions', async () => {
  const harness = setup();
  const { openIdConsent, oauthConsent } = staging.browserAuthentication;
  const unknown = 'synthetic-unissued-consent';
  for (const [path, openId] of [[openIdConsent.path, true], [oauthConsent.path, false]] as const) {
    for (const [contexts, requestedClaims, expectedContext] of [
      [[], undefined, 'null'], [[''], undefined, ''], [[unknown], undefined, unknown],
      [[unknown, 'synthetic-second'], '0_Mobile,2_UUID', unknown],
    ] as const) {
      const target = new URL(path, identityProviderOrigin);
      for (const context of contexts) target.searchParams.append('sessionDataKeyConsent', context);
      if (requestedClaims) target.searchParams.set('requestedClaims', requestedClaims);
      const page = await harness.send(target);
      assert.equal(page.status, 200);
      for (const [name, value] of Object.entries(openIdConsent.headers)) assert.equal(page.headers.get(name), value);
      const html = await page.text();
      assert.match(html, /<html lang="en-US">/);
      const showsClaims = openId && requestedClaims !== undefined;
      const formCount = openId && !showsClaims ? 2 : 1;
      assert.equal([...html.matchAll(/<form[^>]*method="post" action="\/oauth2\/authorize">/g)].length, formCount);
      assert.deepEqual([...html.matchAll(/name="sessionDataKeyConsent" value="([^"]*)"/g)].map(([, value]) => value),
        Array(formCount).fill(expectedContext));
      assert.equal(html.includes('name="user_claims_consent"'), showsClaims);
      assert.deepEqual([...html.matchAll(/name="(consent_\d+)"/g)].map(([, field]) => field), showsClaims ? ['consent_0', 'consent_2'] : []);
    }
  }
  const endpoint = identityProviderOrigin + '/oauth2/authorize';
  for (const id of [undefined, '', 'null', unknown]) {
    const response = await harness.send(endpoint, {
      method: 'POST', body: new URLSearchParams({ consent: 'approve', ...(id !== undefined && { sessionDataKeyConsent: id }) }),
    });
    assert.equal(response.status, 302);
    assert.equal(await response.text(), '');
    const rejected = new URL(response.headers.get('Location')!);
    assert.equal(rejected.origin, identityProviderOrigin);
    assert.equal(rejected.pathname, '/authenticationendpoint/oauth2_error.do');
    assert.deepEqual([...rejected.searchParams.keys()], ['oauthErrorCode', 'oauthErrorMsg', 'crId']);
    assert.equal(rejected.searchParams.get('oauthErrorCode'), 'invalid_request');
    assert.equal(rejected.searchParams.get('oauthErrorMsg'), 'Invalid authorization request');
  }
});
