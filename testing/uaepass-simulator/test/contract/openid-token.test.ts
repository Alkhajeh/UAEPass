import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { test } from 'node:test';
import { identityProviderOrigin, providerOrigin } from '../../src/index.js';
import { basicCredentials } from '../../src/shared/http.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../support/browser-auth.js';
import { assertResponse, auth, authorize, setup, signingBrowser, submitAuthentication, type TokenResponse } from '../support/contract.js';
import { personas, staging } from '../support/fixtures.js';
import { generalProfileScope as scope, location, halfHash, sessionStatePattern } from '../support/openid.js';

const discoveryPath = '/oauth2/token/.well-known/openid-configuration';
const legacyDiscoveryPath = '/oauth2/oidcdiscovery/.well-known/openid-configuration';

test('staging S256 codes bind the verifier at both token endpoints', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication.pkce;
  const proof = (value: string) => createHash('sha256').update(value).digest('base64url');
  const verifier = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM9012';
  const long = 'B'.repeat(125) + '.~-';
  const short = 'A'.repeat(42);
  const tooLong = 'A'.repeat(129);
  const wrong = 'X'.repeat(43);
  const challenge = proof(verifier);
  const primary = providerOrigin + '/idshub/token';
  const secondary = identityProviderOrigin + '/oauth2/token';
  let cookie: string | undefined;
  const cases = [
    [challenge, verifier, undefined, undefined],
    [proof(long), long, undefined, undefined],
    [proof(short), short, undefined, contract.verifierSyntaxError],
    [proof(tooLong), tooLong, undefined, contract.verifierSyntaxError],
    [' ' + challenge + ' ', verifier, undefined, contract.wrongVerifierError],
    [challenge.slice(0, 42) + '?', verifier, undefined, contract.wrongVerifierError],
    [challenge, ' ' + verifier + ' ', undefined, contract.verifierSyntaxError],
    [challenge, undefined, undefined, contract.missingVerifierError],
    [challenge, 'short', undefined, contract.verifierSyntaxError],
    [challenge, wrong, undefined, contract.wrongVerifierError],
    [challenge, undefined, verifier, undefined],
    [challenge, wrong, verifier, undefined],
    [challenge, verifier, wrong, contract.wrongVerifierError],
  ] as const;
  for (const [endpoint, requestedChallenge, formVerifier, queryVerifier, error] of [
    ...cases.flatMap(input => [[primary, ...input] as const, [secondary, ...input] as const]),
    [primary, undefined, verifier, undefined, undefined],
  ] as const) {
    const start = harness.client.authorize('pkce-state');
    start.searchParams.set('scope', 'openid ' + scope);
    if (requestedChallenge !== undefined) {
      start.searchParams.set('code_challenge', requestedChallenge);
      start.searchParams.set('code_challenge_method', 'S256');
    }
    const identity = location(await harness.send(start));
    let issued = await harness.send(identity, cookie ? { headers: { Cookie: cookie } } : undefined);
    if (!cookie) {
      const login = location(issued);
      assert.equal(login.searchParams.get('code_challenge'), challenge);
      assert.equal(login.searchParams.get('code_challenge_method'), 'S256');
      const picker = await harness.send(login);
      const waiting = location(await submitAuthentication(harness, browserSignInFields(await picker.text(), 'sop3')));
      assert.equal(waiting.searchParams.get('code_challenge'), challenge);
      assert.equal(waiting.searchParams.get('code_challenge_method'), 'S256');
      const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
      const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
      issued = await harness.send(location(approved));
      cookie = issued.headers.get('Set-Cookie')?.split(';')[0];
      assert.ok(cookie);
    }
    const callback = location(issued);
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.deepEqual([...callback.searchParams.keys()], ['code', 'session_state', 'state']);
    assert.match(callback.searchParams.get('session_state') ?? '', sessionStatePattern);
    assert.equal(callback.searchParams.get('state'), 'pkce-state');
    const code = callback.searchParams.get('code');
    assert.ok(code);

    const tokenEndpoint = new URL(endpoint);
    if (queryVerifier !== undefined) tokenEndpoint.searchParams.set('code_verifier', queryVerifier);
    const result = await harness.send(tokenEndpoint, {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri,
        ...(formVerifier !== undefined && { code_verifier: formVerifier }) }),
    });
    assert.equal(result.status, error ? 400 : 200);
    assert.equal(result.headers.get('Content-Type'), 'application/json');
    if (error) assert.deepEqual(await result.json(), { error: 'invalid_grant', error_description: error });
    else assert.deepEqual(Object.keys(await result.json() as object).sort(), ['access_token', 'expires_in', 'id_token', 'scope', 'token_type']);
    if (error && queryVerifier === undefined) {
      const replay = await harness.send(endpoint, {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri, code_verifier: verifier }),
      });
      assert.equal(replay.status, 400);
      assert.deepEqual(await replay.json(), {
        error: 'invalid_grant', error_description: staging.authenticationErrors.expiredGrant.description,
      });
    }
  }
});

test('OpenID exchanges include the observed auth_time claim and preserve SSO for nonzero max_age', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const cases = [
    [{}, false], [{ max_age: '0' }, false], [{ max_age: '٠' }, false], [{ max_age: '-1' }, true], [{ max_age: '600' }, true],
    [{ max_age: '1' }, true], [{ max_age: '١' }, true], [{ claims: '{"id_token":{"auth_time":{"essential":true}}}' }, true],
    [{ claims: '' }, false], [{ claims: ' \t\n ' }, false], [{ claims: '\u2003' }, false], [{ claims: '{}' }, false],
    [{ claims: '{"id_token":{"auth_time":null}}' }, false], [{ claims: '{"id_token":{"auth_time":{}}}' }, false],
    [{ claims: '{"id_token":{"auth_time":{"essential":false}}}' }, false],
    [{ claims: '{"id_token":{"auth_time":{"essential":"TrUe"}}}' }, true],
    [{ claims: '{"id_token":{"auth_time":{"essential":" true "}}}' }, false],
    [{ claims: '{"id_token":{"auth_time":{"essential":1}}}' }, false],
    [{ claims: '{"id_token":{"auth_time":{"essential":null}}}' }, false],
    [{ claims: JSON.stringify({ id_token: { auth_time: '{"essential":true}' } }) }, true],
    [{ claims: "{'id_token':{'auth_time':{'essential':true}}}" }, true],
    [{ claims: '{id_token:{auth_time:{essential:true}}}' }, true],
    [{ claims: '{"id_token":{"auth_time":{"essential":true}},}' }, true],
    [{ claims: '{"id_token":{"auth_time":{"essential":true},}}' }, true],
    [{ claims: '{"id_token":{"auth_time":null,}}' }, false],
    [{ claims: '{"id_token":{"auth_time":{"essential":true}}}extra' }, true],
    [{ claims: '[]', max_age: '600' }, true],
    [{ claims: '{"id_token":{"auth_time":"synthetic-invalid"}}', max_age: '600' }, true],
    [{ claims: '[]', max_age: '600' }, true, identityProviderOrigin + '/oauth2/token', 'openid'],
    [{ claims: '{"id_token":{"auth_time":"synthetic-invalid"}}', max_age: '600' }, true, identityProviderOrigin + '/oauth2/token', 'openid'],
    [{ claims: 'synthetic-invalid', max_age: '600' }, true],
    [{ claims: 'null', max_age: '600' }, true],
    [{ claims: 'true', max_age: '600' }, true],
    [{ claims: '17', max_age: '600' }, true],
    [{ claims: '"synthetic"', max_age: '600' }, true],
    [{ claims: '{"id_token":null}', max_age: '600' }, true],
    [{ claims: '{"id_token":[]}', max_age: '600' }, true],
    [{ claims: '{"id_token":"synthetic"}', max_age: '600' }, true],
    [{ claims: '{"id_token":{"auth_time":17}}', max_age: '600' }, true],
    [{ claims: '{"id_token":{"auth_time":""}}', max_age: '600' }, true],
    [{ claims: "{id_token:{email:'synthetic'}}", max_age: '600' }, true],
  ] as const;
  let previousIssueTime = 0;
  for (const [query, includesAuthTime, endpoint = providerOrigin + '/idshub/token', requestedScope = 'openid ' + scope] of cases) {
    harness.advance(5_000);
    const start = new URL('/oauth2/authorize', identityProviderOrigin);
    start.search = harness.client.authorize('oidc-auth-time').search;
    start.searchParams.set('scope', requestedScope);
    start.searchParams.set('prompt', 'none');
    for (const [key, value] of Object.entries(query)) start.searchParams.set(key, value);
    const callback = location(await harness.send(start, { headers: { Cookie: cookie } }));
    assert.deepEqual([...callback.searchParams.keys()], ['code', 'session_state', 'state']);
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const token = await harness.send(endpoint, {
      method: 'POST', headers, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(token.status, 200);
    const { id_token: idToken } = await token.json() as { id_token: string };
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString('utf8')) as { auth_time?: number; iat: number };
    assert.ok(claims.iat > previousIssueTime);
    assert.equal(claims.auth_time, includesAuthTime ? claims.iat : undefined);
    previousIssueTime = claims.iat;
  }
});

test('delayed OpenID exchanges keep authorization time separate from ID token issuance time', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const timing = staging.openIdTokenTiming;
  for (const [endpoint, query] of [
    [providerOrigin + '/idshub/token', { max_age: '600' }],
    [identityProviderOrigin + '/oauth2/token', { max_age: '600' }],
    [identityProviderOrigin + '/oauth2/token', { claims: '{"id_token":{"auth_time":{"essential":true}}}' }],
  ] as const) {
    const start = new URL('/oauth2/authorize', identityProviderOrigin);
    start.search = harness.client.authorize('synthetic-time-state').search;
    start.searchParams.set('scope', 'openid');
    start.searchParams.set('prompt', 'none');
    for (const [key, value] of Object.entries(query)) start.searchParams.set(key, value);
    const authorizedAt = Math.floor(harness.now() / 1000);
    const callback = location(await harness.send(start, { headers: { Cookie: cookie } }));
    const code = callback.searchParams.get('code');
    assert.ok(code);

    harness.advance(timing.redemptionDelayMs);
    const token = await harness.send(endpoint, {
      method: 'POST', headers, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(token.status, 200);
    const { id_token: idToken } = await token.json() as { id_token: string };
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString('utf8')) as { auth_time: number; iat: number };
    assert.equal(claims.auth_time, authorizedAt);
    assert.equal(claims.iat, Math.floor(harness.now() / 1000));
    assert.ok(timing.observedIssueAfterAuthorizationSeconds.includes(claims.iat - claims.auth_time));
  }
});

test('invalid OpenID claims consume a grant and return the staging error from both token endpoints', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const gateway = providerOrigin + '/idshub/token';
  const identity = identityProviderOrigin + '/oauth2/token';
  for (const [claims, endpoint] of [
    ['[]', gateway], ['synthetic-invalid', gateway], ['synthetic-invalid', identity],
    ['null', gateway], ['null', identity], ['true', gateway], ['17', gateway], ['"synthetic"', gateway], ['\u00a0', gateway],
    ['{"id_token":null}', gateway], ['{"id_token":[]}', gateway], ['{"id_token":"synthetic"}', gateway],
    [JSON.stringify({ id_token: '{"auth_time":{"essential":true}}' }), gateway],
    ['{"id_token":{"auth_time":"synthetic"}}', identity], ['{"id_token":{"auth_time":[]}}', gateway],
    ['{"id_token":{"auth_time":false}}', gateway], ['{"id_token":{"auth_time":1}}', gateway],
    ['{"id_token":{"email":"synthetic"}}', gateway], ['{"id_token":{"synthetic_optional_claim":false}}', gateway],
  ] as const) {
    const start = new URL('/oauth2/authorize', identityProviderOrigin);
    start.search = harness.client.authorize('invalid-claims').search;
    start.searchParams.set('scope', 'openid ' + scope);
    start.searchParams.set('prompt', 'none');
    start.searchParams.set('claims', claims);
    const callback = location(await harness.send(start, { headers: { Cookie: cookie } }));
    assert.deepEqual([...callback.searchParams.keys()], ['code', 'session_state', 'state']);
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const request = { method: 'POST', headers, body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri,
    }) };
    const rejected = await harness.send(endpoint, request);
    assert.equal(rejected.status, 500);
    assert.equal(rejected.headers.get('Content-Type'), 'application/json');
    assert.equal(rejected.headers.get('Cache-Control'), null);
    assert.equal(rejected.headers.get('Pragma'), null);
    assert.equal(rejected.headers.get('WWW-Authenticate'), 'Basic realm=stg-ids.uaepass.ae');
    assert.deepEqual(await rejected.json(), { error: 'server_error', error_description: 'Internal Server Error.' });
    const repeated = await harness.send(endpoint, request);
    assert.equal(repeated.status, 400);
    assert.deepEqual(await repeated.json(), {
      error: 'invalid_grant', error_description: 'Inactive authorization code received from token request',
    });
  }
});

test('OpenID requested profile claims and locales leave the observed SOP3 responses intact', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
  const profile = personas.sop3.profile;
  const cases = [
    { claims: '{"id_token":{"email":null},"userinfo":{"email":null}}' },
    { claims: '{"userinfo":{"auth_time":{"essential":true}}}' },
    { claims: '{"id_token":{"synthetic_optional_claim":{"essential":true}},"userinfo":{"synthetic_optional_claim":{"essential":true}}}' },
    { claims_locales: 'ar en-US' }, { claims_locales: 'ar' }, { claims_locales: '' },
    { claims: '{"id_token":{"firstnameAR":{"essential":true},"firstnameEN":null},"userinfo":{"firstnameAR":null}}', claims_locales: 'ar en-US' },
    { claims: '{"userinfo":null}' }, { claims: '{"userinfo":[]}' },
    { claims: '{"userinfo":"synthetic"}' }, { claims: '{"userinfo":{"email":"synthetic"}}' },
  ];
  for (const fields of cases) {
    const start = new URL('/oauth2/authorize', identityProviderOrigin);
    start.search = harness.client.authorize('oidc-claim-profile').search;
    start.searchParams.set('scope', 'openid ' + scope);
    start.searchParams.set('prompt', 'none');
    for (const [name, value] of Object.entries(fields)) start.searchParams.set(name, value);
    const callback = location(await harness.send(start, { headers: { Cookie: cookie } }));
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const response = await harness.send(providerOrigin + '/idshub/token', {
      method: 'POST', headers, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(response.status, 200);
    const { id_token: idToken, access_token: bearer } = await response.json() as { id_token: string; access_token: string };
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.fromEntries(Object.keys(profile).map(key => [key, payload[key]])), profile);
    for (const key of ['auth_time', 'synthetic_optional_claim']) assert.equal(Object.hasOwn(payload, key), false);
    const userInfo = await harness.send(identityProviderOrigin + '/oauth2/userinfo', { headers: { Authorization: 'Bearer ' + bearer } });
    assert.equal(userInfo.status, 200);
    assert.deepEqual(await userInfo.json(), profile);
  }
});

test('SOP3 OpenID exchange returns a fresh verifiable ID token even when its access token is reused', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const discovery = await harness.send(identityProviderOrigin + discoveryPath);
  const alternate = await harness.send(identityProviderOrigin + legacyDiscoveryPath);
  assert.equal(discovery.status, 200);
  assert.equal(alternate.status, 200);
  assert.deepEqual([...discovery.headers], [['content-type', 'application/json']]);
  assert.deepEqual([...alternate.headers], [...discovery.headers]);
  const metadata = await discovery.json() as { issuer: string; jwks_uri: string; token_endpoint: string };
  const alternateMetadata = await alternate.json() as typeof metadata;
  assert.deepEqual(alternateMetadata, metadata);
  assert.deepEqual(Object.keys(alternateMetadata), Object.keys(metadata));
  assert.equal(metadata.issuer, 'https://stg-ids.uaepass.ae:443/oauth2/token');
  const keys = await harness.send(metadata.jwks_uri);
  assert.equal(keys.status, 200);
  const { keys: [jwk] } = await keys.json() as { keys: [JsonWebKey & { kid: string; 'x5t#S256': string }] };
  for (const endpoint of [identityProviderOrigin + discoveryPath, identityProviderOrigin + legacyDiscoveryPath, metadata.jwks_uri]) {
    const head = await harness.send(endpoint, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('Content-Type'), 'application/json');
    assert.equal(await head.text(), '');
    for (const [method, status] of [['POST', 405], ['OPTIONS', 200]] as const) {
      const response = await harness.send(endpoint, { method });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('Allow'), 'POST,GET,OPTIONS,HEAD');
      assert.equal(response.headers.get('Content-Type'), null);
      assert.equal(await response.text(), '');
    }
  }

  async function exchange(tokenEndpoint: string, nonce?: string, onlyOpenId = false) {
    const request = harness.client.authorize('test-state');
    request.searchParams.set('scope', onlyOpenId ? 'openid' : scope + ' openid');
    if (nonce !== undefined) request.searchParams.set('nonce', nonce);
    const identity = location(await harness.send(request));
    const callback = location(await harness.send(identity, { headers: { Cookie: cookie } }));
    assert.equal(callback.searchParams.get('state'), 'test-state');
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const tokenExchange = await harness.send(tokenEndpoint, {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(tokenExchange.status, 200);
    const body = await tokenExchange.json() as { access_token: string; token_type: string; id_token: string; expires_in: number; scope: string };
    assert.deepEqual(Object.keys(body), ['access_token', 'scope', 'id_token', 'token_type', 'expires_in']);
    const [header, payload, signature] = body.id_token.split('.');
    assert.ok(header && payload && signature);
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), {
      x5t: jwk['x5t#S256'], kid: jwk.kid, alg: 'RS256',
    });
    assert.equal(verify('sha256', Buffer.from(header + '.' + payload), createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signature, 'base64url')), true);
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    assert.equal(claims.aud, auth.clientId);
    assert.equal(claims.azp, auth.clientId);
    assert.equal(claims.iss, metadata.issuer);
    assert.equal(claims.nonce, nonce);
    assert.deepEqual(claims.amr, ['UaepassAuthenticatorV2']);
    assert.equal(claims.at_hash, halfHash(body.access_token));
    assert.equal(claims.c_hash, halfHash(code));
    assert.equal(claims.scope, body.scope);
    assert.equal(body.scope, onlyOpenId ? 'openid' : 'openid ' + scope);
    assert.equal(claims.exp - claims.iat, 3600);
    assert.equal(claims.nbf, claims.iat);
    assert.equal(claims.userType, 'SOP3');
    return { body, claims };
  }

  const first = await exchange(providerOrigin + '/idshub/token', 'first-nonce');
  harness.advance(10_000);
  const second = await exchange(metadata.token_endpoint);
  assert.equal(first.body.access_token, second.body.access_token);
  assert.equal(second.body.expires_in, first.body.expires_in - 10);
  assert.equal(second.claims.iat, first.claims.iat + 10);
  assert.equal(second.claims.sid, first.claims.sid);
  assert.notEqual(second.claims.jti, first.claims.jti);
  assert.equal(Object.hasOwn(second.claims, 'nonce'), false);

  const openIdOnly = await exchange(metadata.token_endpoint, undefined, true);
  const info = await harness.send(identityProviderOrigin + '/oauth2/userinfo', {
    headers: { Authorization: 'Bearer ' + openIdOnly.body.access_token },
  });
  const profile = await assertResponse(info, staging.residentSop3UserInfo);
  assert.equal(openIdOnly.claims.sub, profile.sub);
  assert.equal(openIdOnly.claims.uuid, profile.uuid);
  assert.deepEqual(Object.fromEntries(Object.keys(profile).map((name) => [name, openIdOnly.claims[name]])), profile);
});

test('omitted and unrecognized scopes follow the observed SOP3 exchange and UserInfo behavior', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const unrecognized = 'urn:example:synthetic:unsupported';
  for (const requestedScope of [undefined, scope + ' ' + unrecognized]) {
    const authorization = harness.client.authorize('test-state');
    if (requestedScope === undefined) authorization.searchParams.delete('scope');
    else authorization.searchParams.set('scope', requestedScope);
    const identity = location(await harness.send(authorization));
    const callback = location(await harness.send(identity, { headers: { Cookie: cookie } }));
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const exchange = await harness.send(providerOrigin + '/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(exchange.status, 200);
    const token = await exchange.json() as { access_token: string; scope?: string };
    assert.equal(token.scope, requestedScope === undefined ? undefined : unrecognized + ' ' + scope);
    assert.equal(Object.hasOwn(token, 'scope'), requestedScope !== undefined);
    await assertResponse(await harness.send('/idshub/userinfo', {
      headers: { Authorization: 'Bearer ' + token.access_token },
    }), staging.residentSop3UserInfo);
  }
});

test('only ASCII scope separators activate OpenID in the observed scope strings', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  for (const [requested, openId] of [
    ['openid ' + scope, true], ['openid\u00a0' + scope, false],
    ['openid\u2003' + scope, false], ['openid\u2003 ' + scope, false],
  ] as const) {
    const state = 'scope-separator';
    const start = harness.client.authorize(state);
    start.searchParams.set('scope', requested);
    start.searchParams.set('prompt', 'none');
    const identity = location(await harness.send(start));
    assert.equal(identity.searchParams.get('scope'), requested);
    const callback = location(await harness.send(identity, { headers: { Cookie: cookie } }));
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.equal(callback.searchParams.get('state'), state);
    const code = callback.searchParams.get('code');
    assert.ok(code);

    const exchange = await harness.send(providerOrigin + '/idshub/token', {
      method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
    });
    assert.equal(exchange.status, 200);
    const token = await exchange.json() as TokenResponse & { id_token?: string };
    assert.ok(token.access_token);
    assert.equal(token.scope, requested);
    assert.equal(Object.hasOwn(token, 'id_token'), openId);
  }
});
