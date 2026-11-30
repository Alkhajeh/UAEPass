import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityProviderOrigin } from '../../src/index.js';
import { basicCredentials } from '../../src/shared/http.js';
import { appOrigin, assertResponse, auth, authorize, exchangeAt, setup, uuid, type TokenResponse } from '../support/contract.js';
import { staging } from '../support/fixtures.js';

const contract = staging.authenticationIntrospection;
const headers = { Authorization: basicCredentials(auth.clientId, auth.clientSecret) };
const unissuedToken = 'synthetic-inactive-token';
const scope = 'urn:uae:digitalid:profile:general';

test('Android-approved SOP3 tokens match the staged introspection schema and bearer cutoff', async () => {
  const harness = setup();
  harness.advance(250);
  const issuedAtMs = harness.now();
  const { code } = await authorize(harness, 'sop3', [scope]);
  const profile = await harness.client.exchange(code);
  const { access_token: token } = await exchangeAt(harness, 0).response.json() as TokenResponse;
  const query = contract.path + '?' + new URLSearchParams({ token });
  const params = { token };
  const timestamp = Math.floor(issuedAtMs / 1000);
  const { issuer, userDomain, clientDomain, clientName, tenant, lifetimeSeconds } = contract.claims;
  const form = await harness.send(contract.path, { method: 'POST', headers, body: new URLSearchParams(params) });
  const active = await assertResponse(form, contract.active);
  assert.deepEqual(active, {
    sub: profile.sub,
    user_claims: { sub: profile.sub, acr: '', domain: userDomain, amr: '' },
    iss: issuer, active: true, token_type: 'Bearer', client_id: auth.clientId, nbf: timestamp, scope,
    client_claims: { distinguished_name: clientName, name: clientName, sub: auth.clientId, acr: '', domain: clientDomain, amr: '' },
    exp: timestamp + lifetimeSeconds, iat: timestamp, username: active.username,
  });
  assert.ok(active.username.endsWith('@' + tenant));
  assert.deepEqual(await assertResponse(await harness.send(query, { headers }), contract.active), active);
  const identity = new URL('/oauth2/introspect', identityProviderOrigin);
  const introspect = (path: string | URL) =>
    harness.send(path, { method: 'POST', headers, body: new URLSearchParams(params) });
  const direct = await introspect(identity);
  assert.deepEqual(await assertResponse(direct, contract.active), active);
  const gatewayUserInfo = staging.residentSop3UserInfo.request.path;
  const identityUserInfo = new URL('/oauth2/userinfo', identityProviderOrigin);
  const bearer = { Authorization: `Bearer ${token}` };
  const { minimumRemainingValidityMs, observedOffsetsFromIntrospectionExpMs } = contract.expiry;
  const msUntilCutoff = lifetimeSeconds * 1000 - minimumRemainingValidityMs;
  const cutoffRelativeToExp = issuedAtMs + msUntilCutoff - active.exp * 1000;
  assert.ok(cutoffRelativeToExp > observedOffsetsFromIntrospectionExpMs.lastAllActive.lastResponse);
  assert.ok(cutoffRelativeToExp < observedOffsetsFromIntrospectionExpMs.firstAllInactive.firstRequest);
  harness.advance(msUntilCutoff - 1);
  for (const path of [contract.path, identity]) {
    const before = await introspect(path);
    assert.equal(before.status, contract.expiry.before.introspectionStatus);
    assert.equal((await assertResponse(before, contract.active)).active, contract.expiry.before.active);
  }
  for (const path of [gatewayUserInfo, identityUserInfo]) {
    const valid = await harness.send(path, { headers: bearer });
    assert.equal(valid.status, contract.expiry.before.userInfoStatus);
    assert.equal((await assertResponse(valid, staging.residentSop3UserInfo)).sub, profile.sub);
    assert.equal(valid.headers.get('Cache-Control'), path === identityUserInfo ? 'no-store' : null);
    assert.equal(valid.headers.get('Pragma'), path === identityUserInfo ? 'no-cache' : null);
  }

  harness.advance(1);
  for (const path of [contract.path, identity]) {
    const after = await introspect(path);
    assert.equal(after.status, contract.expiry.after.introspectionStatus);
    assert.deepEqual(await assertResponse(after, contract.inactive), { active: contract.expiry.after.active });
  }
  for (const path of [gatewayUserInfo, identityUserInfo]) {
    const response = await harness.send(path, { headers: bearer });
    const expiry = contract.expiry.after;
    assert.equal(response.status, expiry.userInfoStatus);
    assert.equal(response.headers.get('Content-Type'), 'application/json');
    assert.equal(response.headers.get('WWW-Authenticate'), path === identityUserInfo ? expiry.identityUserInfoChallenge : null);
    assert.equal(response.headers.get('Cache-Control'), null);
    assert.equal(response.headers.get('Pragma'), null);
    assert.deepEqual(await response.json(), { error_description: expiry.userInfoDescription, error: expiry.userInfoError });
  }
});

test('omitted and equivalent scopes reuse tokens and match the staging introspection fields', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const general = 'urn:uae:digitalid:profile:general';
  const optional = general + ':unifiedId';
  const normalized = `openid ${general} ${optional}`;
  const { scope: _scope, ...activeWithoutScope } = contract.active.body;
  const seen = new Map<string, string>();
  const identityToken = new URL('/oauth2/token', identityProviderOrigin);
  const identityIntrospection = new URL('/oauth2/introspect', identityProviderOrigin);
  const identityUserInfo = new URL('/oauth2/userinfo', identityProviderOrigin);

  for (const [requested, expected] of [
    [undefined, ''], ['', ''], ['  ', ''],
    [`openid ${general} ${general} ${optional} openid`, normalized], [`${optional} ${general} openid`, normalized],
    [`   ${optional}  ${general}\topenid  `, normalized],
    [`openid   ${general}`, `openid ${general}`], [`openid\t${general}`, `openid ${general}`],
    [`urn:synthetic:zulu ${general} urn:synthetic:alpha`, `urn:synthetic:alpha urn:synthetic:zulu ${general}`],
  ] as const) {
    const start = harness.client.authorize('scope-parity');
    if (requested === undefined) start.searchParams.delete('scope');
    else start.searchParams.set('scope', requested);
    const directOnly = requested?.includes('\t');
    const entry = directOnly ? new URL('/oauth2/authorize' + start.search, identityProviderOrigin)
      : new URL((await harness.send(start)).headers.get('Location')!);
    for (const endpoint of directOnly ? [identityToken] : ['/idshub/token', identityToken]) {
      const callback = new URL((await harness.send(entry, { headers: { Cookie: cookie } })).headers.get('Location')!);
      const code = callback.searchParams.get('code');
      assert.ok(code);
      const exchanged = await harness.send(endpoint, {
        method: 'POST', headers,
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
      });
      assert.equal(exchanged.status, 200);
      const issued = await exchanged.json() as TokenResponse;
      const token = issued.access_token;
      assert.equal(Object.hasOwn(issued, 'scope'), Boolean(expected));
      assert.equal(issued.scope, expected || undefined);
      const previous = seen.get(expected);
      if (previous) assert.equal(token, previous);
      seen.set(expected, token);

      const direct = endpoint === identityToken;
      const response = await harness.send(direct ? identityIntrospection : contract.path, {
        method: 'POST', headers, body: new URLSearchParams({ token }),
      });
      const claims = await assertResponse(response, {
        ...contract.active, body: expected ? contract.active.body : activeWithoutScope,
      });
      assert.equal(claims.active, true);
      assert.equal(Object.hasOwn(claims, 'scope'), Boolean(expected));
      assert.equal(claims.scope, expected || undefined);
      const userInfo = await harness.send(direct ? identityUserInfo : '/idshub/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const profile = await assertResponse(userInfo, staging.residentSop3UserInfo);
      assert.equal(profile.sub, claims.sub);
    }
  }
  assert.notEqual(seen.get(''), seen.get(normalized));
});

test('the advertised identity introspection endpoint restricts methods and reports missing input', async () => {
  const harness = setup();
  const target = new URL('/oauth2/introspect', identityProviderOrigin);
  const missing = await harness.send(target, { method: 'POST', headers });
  assert.deepEqual(await assertResponse(missing, contract.invalidInput), { error: 'Invalid input' });
  const unsupportedType = await harness.send(target, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(unsupportedType.status, 415);
  assert.equal(await unsupportedType.text(), '');
  target.searchParams.set('token', unissuedToken);
  assert.deepEqual(await assertResponse(await harness.send(target, { method: 'POST', headers }), contract.inactive), { active: false });
  for (const [method, status] of [['HEAD', 405], ['GET', 405], ['OPTIONS', 200]] as const) {
    const response = await harness.send(target, { method, headers });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Allow'), 'POST,GET,OPTIONS,HEAD');
    assert.equal(await response.text(), '');
  }
  for (const method of ['GET', 'HEAD']) {
    const failure = await harness.send(target, { method });
    assert.equal(failure.status, 401);
    assert.equal(failure.headers.get('WWW-Authenticate'), 'Bearer realm=stg-ids.uaepass.ae');
    assert.equal(failure.headers.get('Allow'), null);
    if (method === 'HEAD') assert.equal(await failure.text(), '');
    else assert.equal((await failure.json() as { description: string }).description, 'AuthenticationHandler not found.');
  }

  const unsupported = { 'Content-Type': 'text/plain; charset=synthetic-unknown' };
  const anonymous = await harness.send(target, { method: 'POST', headers: unsupported });
  assert.equal(anonymous.status, 401);
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST']) {
    const error = await harness.send(target, { method, headers: { ...headers, ...unsupported } });
    assert.equal(error.status, 500);
    assert.equal(error.headers.get('Content-Type'), 'text/html;charset=utf-8');
    assert.equal(error.headers.get('Allow'), null);
    assert.equal(error.headers.get('WWW-Authenticate'), null);
    if (method === 'HEAD') assert.equal(await error.text(), '');
    else assert.match(await error.text(), /<title>HTTP Status 500 – Internal Server Error<\/title>/);
  }
});

test('introspection applies staged token selection across query, form, and HTTP methods', async () => {
  const harness = setup();
  const query = contract.path + '?token=' + unissuedToken;
  for (const method of ['POST', 'GET', 'HEAD', 'OPTIONS', 'PATCH']) {
    const response = await harness.send(query, { method, headers });
    if (method === 'HEAD') {
      await assertResponse(response, { status: contract.inactive.status, headers: contract.inactive.headers });
    } else {
      assert.deepEqual(await assertResponse(response, contract.inactive), { active: false });
    }
  }

  const post = (path: string, form?: Record<string, string>) => harness.send(path, {
    method: 'POST', headers, ...(form && { body: new URLSearchParams(form) }),
  });
  for (const response of [
    await post(contract.path),
    await post(contract.path + '?token='),
    await post(contract.path, { token: '' }),
    await post(contract.path, { token: ' ' }),
  ]) {
    await assertResponse(response, contract.missingToken);
  }
  for (const response of [
    await post(query, { other: 'fixture' }),
    await post(query, { token: '' }),
    await post(contract.path + '?token=&token=' + unissuedToken),
  ]) {
    assert.deepEqual(await assertResponse(response, contract.invalidInput), { error: 'Invalid input' });
  }
  assert.deepEqual(await assertResponse(await post(contract.path + '?token=', { token: unissuedToken }), contract.inactive), { active: false });
  assert.deepEqual(await assertResponse(await post(query + '&token=second-fixture'), contract.inactive), { active: false });
});

test('introspection validates bodies, media types and credentials in the staging host order', async () => {
  const harness = setup();
  const gateway = contract.path;
  const identity = new URL('/oauth2/introspect', identityProviderOrigin).href;
  const params = () => new URLSearchParams({ token: unissuedToken });
  const multipart = new FormData();
  multipart.set('token', unissuedToken);
  const unrelatedMultipart = new FormData();
  unrelatedMultipart.set('other', 'fixture');
  const rawForm = new TextEncoder().encode(params().toString());
  const formType = 'application/x-www-form-urlencoded';
  const query = '?token=' + unissuedToken;
  const post = (path: string, body: RequestInit['body'], type?: string, authHeaders: Record<string, string> = headers) =>
    harness.send(path, { method: 'POST', body: body ?? null, headers: { ...authHeaders, ...(type && { 'Content-Type': type }) } });

  for (const path of [gateway, identity]) {
    for (const request of [
      post(path, params(), formType + '; charset=UTF-8'),
      post(path + query, new URLSearchParams()),
      post(path, new URLSearchParams([['token', unissuedToken], ['token', '']])),
    ]) {
      assert.deepEqual(await assertResponse(await request, contract.inactive), { active: false });
    }
    for (const form of [new URLSearchParams([['token', ''], ['token', unissuedToken]]), new URLSearchParams({ token: '' })]) {
      assert.deepEqual(await assertResponse(await post(path + query, form), contract.invalidInput), { error: 'Invalid input' });
    }
    for (const request of [
      post(path, multipart),
      post(path + query, unrelatedMultipart),
      post(path + query, null, 'application/json'),
    ]) {
      const response = await request;
      await assertResponse(response, contract.unsupportedMedia);
      assert.equal(await response.text(), '');
    }
    const noCredentials = await post(path, multipart, undefined, {});
    assert.equal((await assertResponse(noCredentials, contract.clientFailure)).description, contract.clientFailure.descriptions.missing);
  }

  for (const request of [
    post(gateway, null, undefined, {}),
    post(gateway, unrelatedMultipart),
    post(gateway + query, '{}', 'application/json'),
    post(gateway + query, '{}', 'application/json', {}),
    post(gateway + query, params(), formType.toUpperCase()),
    post(gateway + query, rawForm),
  ]) {
    const response = await request;
    await assertResponse(response, contract.missingToken);
    assert.equal(await response.text(), '');
  }

  for (const request of [post(identity, rawForm), post(identity, params(), formType.toUpperCase())]) {
    assert.deepEqual(await assertResponse(await request, contract.inactive), { active: false });
  }
  const identityJson = await post(identity + query, '{}', 'application/json');
  await assertResponse(identityJson, contract.unsupportedMedia);
  assert.equal(await identityJson.text(), '');
  const identityUnauthenticated = await post(identity + query, '{}', 'application/json', {});
  assert.equal((await assertResponse(identityUnauthenticated, contract.clientFailure)).description, contract.clientFailure.descriptions.missing);
});

test('introspection follows the staged content-type whitespace and form charset behavior', async () => {
  const harness = setup();
  const gateway = contract.path;
  const identity = new URL('/oauth2/introspect', identityProviderOrigin).href;
  const formType = 'application/x-www-form-urlencoded';
  const post = (path: string, contentType: string, hasBody = true) => harness.send(path, {
    method: 'POST', headers: { ...headers, 'Content-Type': contentType },
    ...(hasBody && { body: new URLSearchParams({ token: unissuedToken }) }),
  });
  for (const path of [gateway, identity]) {
    for (const charset of ['UTF-8', '"UTF-8"', 'ISO-8859-1']) {
      assert.deepEqual(await assertResponse(await post(path, formType + '; charset=' + charset), contract.inactive), { active: false });
    }
    const missingCharset = await post(path, formType + '; charset=');
    await assertResponse(missingCharset, { status: 500, headers: { 'content-type': null } });
  }
  const padded = formType + ' ; charset=UTF-8';
  await assertResponse(await post(gateway, padded), contract.missingToken);
  assert.deepEqual(await assertResponse(await post(identity, padded), contract.inactive), { active: false });
  const unsupported = formType + '; charset=synthetic-unknown';
  const query = '?token=' + unissuedToken;
  for (const hasBody of [true, false]) {
    await assertResponse(await post(gateway + query, unsupported, hasBody), contract.missingToken);
    const error = await post(identity + query, unsupported, hasBody);
    assert.equal(error.status, 500);
    assert.equal(error.headers.get('Content-Type'), 'text/html;charset=utf-8');
    assert.equal(error.headers.get('Cache-Control'), null);
    assert.equal(error.headers.get('Pragma'), null);
    assert.match(await error.text(), /<title>HTTP Status 500 – Internal Server Error<\/title>/);
  }
});

test('both staging introspection endpoints distinguish access tokens from ID tokens across type hints', async () => {
  const harness = setup();
  const { code } = await authorize(harness, 'sop3', ['openid', scope]);
  const exchange = await harness.send('/idshub/token', {
    method: 'POST', headers, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
  });
  assert.equal(exchange.status, 200);
  const issued = await exchange.json() as TokenResponse & { id_token: string };
  for (const path of [contract.path, new URL('/oauth2/introspect', identityProviderOrigin)]) {
    for (const [token, active, hints] of [
      [issued.access_token, true, [undefined, 'access_token', 'refresh_token', 'id_token', '']],
      [issued.id_token, false, [undefined, 'access_token', 'refresh_token', 'id_token', '']],
      [unissuedToken, false, ['access_token', 'refresh_token', '', 'synthetic-unsupported']],
    ] as const) {
      for (const hint of hints) {
        const response = await harness.send(path, {
          method: 'POST', headers,
          body: new URLSearchParams({ token, ...(hint !== undefined && { token_type_hint: hint }) }),
        });
        if (active) {
          const claims = await assertResponse(response, contract.active);
          assert.equal(claims.active, true);
          assert.equal(claims.scope, issued.scope);
        } else {
          assert.deepEqual(await assertResponse(response, contract.inactive), { active: false });
        }
      }
    }
  }
});

test('introspection rejects missing, malformed, or incorrect staging client authentication', async () => {
  const harness = setup();
  const descriptions = contract.clientFailure.descriptions;
  for (const [authorization, description] of [
    [undefined, descriptions.missing],
    [headers.Authorization.replace('Basic', 'basic'), descriptions.missing],
    [headers.Authorization.replace('Basic ', 'Basic\t'), descriptions.missing],
    [headers.Authorization.replace('Basic ', 'Basic  '), descriptions.emptyBasic],
    ['Basic', descriptions.emptyBasic],
    ['Basic ?', descriptions.malformed],
    [basicCredentials('synthetic-unregistered-client', 'incorrect-fixture'), descriptions.incorrect],
    [basicCredentials('', 'incorrect-fixture'), descriptions.malformed],
    [basicCredentials(' ', 'incorrect-fixture'), descriptions.malformed],
    [basicCredentials(auth.clientId, ''), descriptions.malformed],
    [basicCredentials(auth.clientId, ' '), descriptions.malformed],
    ['Bearer ' + unissuedToken, descriptions.incorrect],
  ] as const) {
    for (const endpoint of [contract.path, new URL('/oauth2/introspect', identityProviderOrigin)]) {
      const response = await harness.send(endpoint, {
        method: 'POST',
        headers: authorization === undefined ? {} : { Authorization: authorization },
        body: new URLSearchParams({ token: unissuedToken }),
      });
      const failure = await assertResponse(response, contract.clientFailure);
      assert.match(failure.traceId, uuid);
      assert.deepEqual(failure, { traceId: failure.traceId, code: 401, description, message: 'Unauthorized' });
    }
  }
});

test('the public sandbox requires a header for introspection despite advertising client_secret_post', async () => {
  const harness = setup();
  const discovery = await harness.send(identityProviderOrigin + '/oauth2/token/.well-known/openid-configuration');
  assert.equal(discovery.status, 200);
  const metadata = await discovery.json() as { introspection_endpoint_auth_methods_supported: string[] };
  assert.deepEqual(metadata.introspection_endpoint_auth_methods_supported, ['client_secret_basic', 'client_secret_post']);

  const fields = new URLSearchParams({ client_id: auth.clientId, client_secret: auth.clientSecret, token: unissuedToken });
  for (const endpoint of [contract.path, identityProviderOrigin + '/oauth2/introspect']) {
    for (const response of [
      await harness.send(endpoint + '?' + fields, { method: 'POST' }),
      await harness.send(endpoint, { method: 'POST', body: fields }),
    ]) {
      const failure = await assertResponse(response, contract.clientFailure);
      assert.match(failure.traceId, uuid);
      assert.deepEqual(Object.keys(failure), ['traceId', 'code', 'description', 'message']);
      assert.deepEqual(failure, { traceId: failure.traceId, code: 401, description: contract.clientFailure.descriptions.missing, message: 'Unauthorized' });
    }
  }
});

test('both introspection routes return the observed registered-client error for an incorrect secret', async () => {
  const clientId = 'synthetic_fixture';
  const harness = setup({ auth: { ...auth, clientId } });
  const expected = contract.registeredClientFailure;
  const description = expected.description.replace('{clientId}', 'synthetic\\_fixture');
  const identity = new URL('/oauth2/introspect', identityProviderOrigin);
  for (const endpoint of [contract.path, identity]) {
    for (const secret of ['synthetic-incorrect', 'synthetic:incorrect']) {
      const response = await harness.send(endpoint, {
        method: 'POST', headers: { Authorization: basicCredentials(clientId, secret), Origin: appOrigin },
        body: new URLSearchParams({ token: unissuedToken }),
      });
      const failure = await assertResponse(response, expected);
      assert.match(failure.traceId, uuid);
      assert.deepEqual(failure, { traceId: failure.traceId, code: 503, description, message: expected.message });
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
      assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
      assert.equal(response.headers.get('Origin'), endpoint === identity ? null : appOrigin);
    }
  }
});
