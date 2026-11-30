import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { identityProviderOrigin, providerOrigin } from '../../src/index.js';
import { exchangePath, generalProfileScope, oauthTokenPath, tokenClientChallenge } from '../../src/protocol/auth.js';
import { auth, authorize, setup, type TokenResponse } from '../support/contract.js';
import { staging } from '../support/fixtures.js';

const endpoint = new URL(oauthTokenPath, identityProviderOrigin);
const allow = 'POST,GET,OPTIONS,HEAD';
const basic = (client: string, secret: string) => 'Basic ' + Buffer.from(`${client}:${secret}`).toString('base64');
const authorization = basic(auth.clientId, auth.clientSecret);
const fakeGrant = { grant_type: 'authorization_code', code: 'synthetic-unissued', redirect_uri: auth.redirectUri };
const invalidCode = 'Invalid authorization code received from token request';
const repeatedFields = 'Invalid request with repeated parameters.';

async function tokenError(response: Response, status: number, error: string, description: string, challenge: string | null = null) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Content-Type'), 'application/json');
  assert.equal(response.headers.get('WWW-Authenticate'), challenge);
  assert.equal(response.headers.get('Expires'), null);
  const fields = await response.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(fields), staging.authenticationToken.errorFieldOrder);
  assert.deepEqual(fields, { error, error_description: description });
}

test('the identity token endpoint distinguishes methods and supported request media', async () => {
  const harness = setup();
  const query = new URL(endpoint + '?' + new URLSearchParams(fakeGrant));
  for (const [method, status] of [['OPTIONS', 200], ['GET', 405], ['HEAD', 405]] as const) {
    const response = await harness.send(query, { method });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Allow'), allow);
    assert.equal(response.headers.get('Content-Type'), null);
    assert.equal(await response.text(), '');
  }

  const noMedia = await harness.send(query, { method: 'POST', headers: { Authorization: authorization } });
  assert.equal(noMedia.status, 415);
  assert.equal(noMedia.headers.get('Content-Type'), null);
  assert.equal(await noMedia.text(), '');
  const mediaCase = await harness.send(query, {
    method: 'POST', headers: { 'Content-Type': 'APPLICATION/JSON', Authorization: authorization },
    body: '{}',
  });
  await tokenError(mediaCase, 400, 'invalid_request',
    'Bad request content type. Expecting: application/x-www-form-urlencoded or application/json');
});

test('identity token encoding follows staging media-type and charset errors', async () => {
  const harness = setup();
  const query = new URL(endpoint + '?' + new URLSearchParams(fakeGrant));
  const post = (target: URL, contentType: string, body: string | null) => harness.send(target, {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': contentType }, body,
  });
  for (const [type, body] of [
    ['application/x-www-form-urlencoded', new URLSearchParams(fakeGrant).toString()],
    ['application/json', JSON.stringify(fakeGrant)],
  ] as const) {
    for (const charset of ['UTF-8', '"UTF-8"', 'ISO-8859-1']) {
      await tokenError(await post(endpoint, type + '; charset=' + charset, body), 400, 'invalid_grant', invalidCode);
    }
    await tokenError(await post(endpoint, type + ' ; charset=UTF-8', body), 400, 'invalid_request',
      'Bad request content type. Expecting: application/x-www-form-urlencoded or application/json');
    const empty = await post(endpoint, type + '; charset=', body);
    assert.equal(empty.status, 500);
    assert.equal(empty.headers.get('Content-Type'), null);
    assert.equal(await empty.text(), '');
    for (const submittedBody of [null, body]) {
      const unsupported = await post(query, type + '; charset=synthetic-unknown', submittedBody);
      assert.equal(unsupported.status, 500);
      assert.equal(unsupported.headers.get('Content-Type'), 'text/html;charset=utf-8');
      assert.equal(unsupported.headers.get('WWW-Authenticate'), null);
      assert.match(await unsupported.text(), /<title>HTTP Status 500 – Internal Server Error<\/title>/);
    }
  }
});

test('identity token Accept checks preserve a usable authorization code and follow method and media precedence', async () => {
  const harness = setup();
  const { code } = await authorize(harness, 'sop3');
  const body = new URLSearchParams({ ...fakeGrant, code });
  const type = 'application/x-www-form-urlencoded';
  const post = (accept: string, contentType = type) => harness.send(endpoint, {
    method: 'POST', headers: { Accept: accept, Authorization: authorization, 'Content-Type': contentType }, body,
  });
  for (const [method, status] of [['GET', 405], ['HEAD', 405], ['OPTIONS', 200], ['PUT', 405]] as const) {
    const response = await harness.send(endpoint, { method, headers: { Accept: 'application/xml' } });
    assert.equal(response.status, status);
    assert.deepEqual([...response.headers], [['allow', allow]]);
    assert.equal(await response.text(), '');
  }
  for (const [contentType, status] of [[type, 406], [type.toUpperCase(), 406], [type + '; charset=', 406], ['text/plain', 415]] as const) {
    const response = await post('application/xml', contentType);
    assert.equal(response.status, status);
    assert.deepEqual([...response.headers], []);
    assert.equal(await response.text(), '');
  }
  const malformed = await post('application/xml', type + '; charset=unknown-encoding');
  assert.equal(malformed.status, 500);
  assert.equal(malformed.headers.get('Content-Type'), 'text/html;charset=utf-8');

  const response = await post('application/json; charset=UTF-8');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/json;charset=UTF-8');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Pragma'), 'no-cache');
  assert.equal(typeof (await response.json() as TokenResponse).access_token, 'string');

  for (const [accept, contentType] of [
    ['application/json;version=2', 'application/json;version=2'],
    ['application/json;charset=unknown-encoding', 'application/json;charset=UTF-8'],
  ] as const) {
    const inactive = await post(accept);
    assert.equal(inactive.status, 400);
    assert.equal(inactive.headers.get('Content-Type'), contentType);
    assert.equal((await inactive.json() as { error: unknown }).error, 'invalid_grant');
  }
});

test('gateway token encoding follows staging form charset and separator handling', async () => {
  const harness = setup();
  const gateway = new URL(exchangePath, providerOrigin);
  const body = new URLSearchParams(fakeGrant).toString();
  const form = 'application/x-www-form-urlencoded';
  const charsets = ['UTF-8', '"UTF-8"', 'ISO-8859-1', 'synthetic-unknown', ''];
  const post = (url: URL, contentType: string, submittedBody: string | null) => harness.send(url, {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': contentType }, body: submittedBody,
  });
  for (const [url, media, submittedBody] of [
    ...charsets.map(charset => [gateway, `${form}; charset=${charset}`, body] as const),
    [new URL(`${gateway}?${body}`), `${form}; charset=synthetic-unknown`, null],
  ] as const) {
    const response = await post(url, media, submittedBody);
    assert.equal(response.status, 400);
    assert.deepEqual([...response.headers], [['content-type', 'application/json']]);
    const fields = await response.json() as Record<string, unknown>;
    assert.deepEqual(Object.entries(fields), [['error_description', invalidCode], ['error', 'invalid_grant']]);
  }
  const padded = await post(gateway, `${form} ; charset=UTF-8`, body);
  assert.equal(padded.status, 400);
  assert.deepEqual([...padded.headers], [['content-type', 'application/json']]);
  assert.deepEqual(await padded.json(), { error: 'Bad grant type' });

  for (const charset of charsets) {
    const { code } = await authorize(harness, 'sop3', [generalProfileScope]);
    const grant = new URLSearchParams({ ...fakeGrant, code }).toString();
    const exchanged = await post(gateway, `${form}; charset=${charset}`, grant);
    assert.equal(exchanged.status, 200);
    assert.deepEqual([...exchanged.headers], [['content-type', 'application/json']]);
    const token = await exchanged.json() as TokenResponse;
    assert.deepEqual(Object.keys(token), staging.authenticationToken.scopedFieldOrder);
    assert.ok(token.access_token);
    assert.equal(token.scope, generalProfileScope);
    assert.equal(token.token_type, 'Bearer');
  }
});

test('the gateway token endpoint distinguishes a missing multipart boundary from an unmatched boundary', async () => {
  const harness = setup();
  const gateway = new URL(exchangePath, providerOrigin);
  const query = new URL(gateway + '?' + new URLSearchParams(fakeGrant));
  const form = new FormData();
  for (const [key, value] of Object.entries(fakeGrant)) form.set(key, value);
  const encoded = new Request(gateway, { method: 'POST', body: form });
  const media = encoded.headers.get('Content-Type');
  assert.ok(media);
  const bytes = await encoded.arrayBuffer();
  const post = (target: URL, contentType: string, body: ArrayBuffer | null) => harness.send(target, {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': contentType }, body,
  });
  const base = 'multipart/form-data';
  for (const target of [gateway, query, new URL(gateway + '?grant_type=synthetic-unsupported')]) {
    const missing = await post(target, base, bytes);
    assert.equal(missing.status, 500);
    assert.equal(missing.headers.get('Content-Type'), 'application/json; charset=utf-8');
    const failure = await missing.json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(failure).sort(), ['details', 'stack']);
    assert.equal(typeof failure.details, 'string');
    assert.equal(typeof failure.stack, 'string');
  }
  for (const type of [media, media + '; charset=UTF-8', media.replace(/boundary=(.+)/, 'boundary="$1"')]) {
    await tokenError(await post(gateway, type, bytes), 400, 'invalid_grant', invalidCode);
  }
  await tokenError(await post(query, base, null), 400, 'invalid_grant', invalidCode);
  await tokenError(await post(query, base + '; boundary=synthetic-other', bytes), 400, 'invalid_grant', invalidCode);
  const padded = media.replace(';', ' ;');
  const noQuery = await post(gateway, padded, bytes);
  assert.equal(noQuery.status, 400);
  assert.deepEqual(await noQuery.json(), { error: 'Bad grant type' });
  const withQuery = await post(query, padded, bytes);
  assert.equal(withQuery.status, 500);
  assert.equal(withQuery.headers.get('Content-Type'), 'text/plain; charset=utf-8');
  assert.equal(await withQuery.text(), '');
});

test('identity exchange validates request fields before credentials and prefers query parameters', async () => {
  const harness = setup();
  const send = (body: URLSearchParams, query?: URLSearchParams, credentials?: string) =>
    harness.send(query ? new URL(endpoint + '?' + query) : endpoint, {
      method: 'POST', body, ...(credentials && { headers: { Authorization: credentials } }),
    });
  await tokenError(await send(new URLSearchParams()), 400, 'invalid_request', 'Missing grant_type parameter value');
  await tokenError(await send(new URLSearchParams({ ...fakeGrant, grant_type: 'synthetic-unsupported' })),
    400, 'invalid_request', 'Unsupported grant_type value');
  await tokenError(await send(new URLSearchParams({ grant_type: fakeGrant.grant_type })),
    400, 'invalid_request', 'Missing parameters: code redirect_uri');
  await tokenError(await send(new URLSearchParams({ grant_type: 'refresh_token' })),
    400, 'invalid_request', 'Missing parameters: refresh_token');
  await tokenError(await send(new URLSearchParams([['code', 'first'], ['code', 'second']])),
    400, 'invalid_request', repeatedFields);
  await tokenError(await send(new URLSearchParams(fakeGrant), new URLSearchParams([['code', 'first'], ['code', 'second']])),
    400, 'invalid_request', repeatedFields);
  await tokenError(await send(new URLSearchParams(fakeGrant), new URLSearchParams({ code: '' }), authorization),
    400, 'invalid_request', 'Missing parameters: code');
  await tokenError(await send(new URLSearchParams({ ...fakeGrant, grant_type: 'synthetic-unsupported' }),
    new URLSearchParams({ grant_type: fakeGrant.grant_type }), authorization), 400, 'invalid_grant', invalidCode);
  await tokenError(await send(new URLSearchParams(), new URLSearchParams(fakeGrant), authorization),
    400, 'invalid_grant', invalidCode);

  const formCredentials = { client_id: auth.clientId, client_secret: auth.clientSecret };
  await tokenError(await send(new URLSearchParams(fakeGrant), new URLSearchParams(formCredentials)),
    401, 'invalid_client', 'Unsupported Client Authentication Method!', tokenClientChallenge);
  await tokenError(await send(new URLSearchParams({ ...fakeGrant, ...formCredentials })), 400, 'invalid_grant', invalidCode);
  await tokenError(await send(new URLSearchParams(fakeGrant), undefined, basic(auth.clientId, 'synthetic-wrong-secret')),
    401, 'invalid_client', 'Client credentials are invalid.', tokenClientChallenge);
  await tokenError(await send(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'synthetic-refresh-token' }),
    undefined, authorization), 400, 'unauthorized_client',
    'The authenticated client is not authorized to use this authorization grant type');
});

test('identity exchange accepts JSON parameters but requires credentials outside the JSON body', async () => {
  const harness = setup();
  const send = (body: string, credentials?: string) => harness.send(endpoint, {
    method: 'POST', body, headers: { 'Content-Type': 'application/json; charset=UTF-8', ...(credentials && { Authorization: credentials }) },
  });
  await tokenError(await send(JSON.stringify(fakeGrant), authorization), 400, 'invalid_grant', invalidCode);
  await tokenError(await send('{', authorization), 400, 'invalid_request', 'Malformed or unsupported request payload');
  await tokenError(await send(JSON.stringify({ ...fakeGrant, code: null }), authorization),
    400, 'invalid_request', 'Missing parameters: code');
  const duplicate = JSON.stringify(fakeGrant).slice(0, -1) + ',"code":"synthetic-repeated"}';
  await tokenError(await send(duplicate, authorization), 400, 'invalid_request', repeatedFields);
  await tokenError(await send(JSON.stringify({ ...fakeGrant, client_id: auth.clientId, client_secret: auth.clientSecret })),
    401, 'invalid_client', 'Unsupported Client Authentication Method!', tokenClientChallenge);
});

test('both token routes distinguish malformed Basic credentials from a decoded client rejection', async () => {
  const harness = setup();
  const unknownClient = 'synthetic-user';
  const unknownHeader = basic(unknownClient, 'synthetic-secret');
  const validForm = { client_id: auth.clientId, client_secret: auth.clientSecret };
  for (const url of [providerOrigin + exchangePath, endpoint]) {
    const send = (header: string, fields: Record<string, string> = {}) => harness.send(url, {
      method: 'POST', headers: { Authorization: header }, body: new URLSearchParams({ ...fakeGrant, ...fields }),
    });
    await tokenError(await send(authorization.replace(/=+$/, '')), 400, 'invalid_grant', invalidCode);
    for (const header of [unknownHeader, unknownHeader.replace(/=+$/, '')]) {
      await tokenError(await send(header), 401, 'invalid_client',
        `A valid OAuth client could not be found for client_id: ${unknownClient}`, tokenClientChallenge);
    }
    for (const header of ['Basic A', 'Basic AA', 'Basic ==', 'Basic YTpi synthetic']) {
      const response = await send(header);
      assert.equal(response.status, 401);
      assert.deepEqual([...response.headers], [['content-type', 'text/html;charset=utf-8']]);
      assert.match(await response.text(), /Unauthorized/);
    }
    for (const [header, diagnostic] of [
      [authorization + '=', 'Input byte array has wrong 4-byte ending unit'],
      [unknownHeader.slice(0, -1), 'Input byte array has wrong 4-byte ending unit'],
      ['Basic ABCDE', 'Last unit does not have enough valid bits'],
      ['Bearer synthetic-unissued-token', 'Illegal base64 character 20'],
    ] as const) {
      const response = await send(header, header.startsWith('Bearer ') ? validForm : {});
      assert.equal(response.status, 500);
      assert.deepEqual([...response.headers], [['content-type', 'application/json;charset=UTF-8']]);
      assert.equal(await response.text(), diagnostic);
    }
    await tokenError(await send('Basic YWJj'), 401, 'invalid_client',
      'Unsupported Client Authentication Method!', tokenClientChallenge);
  }
});

test('advertised token grants return the observed missing-field or public sandbox errors', async () => {
  const harness = setup();
  const gateway = providerOrigin + exchangePath;
  const send = (target: string | URL, grant_type: string, scope?: string) => harness.send(target, {
    method: 'POST', headers: { Authorization: authorization },
    body: new URLSearchParams({ grant_type, ...(scope !== undefined && { scope }) }),
  });
  for (const [grantType, required] of Object.entries(staging.identityGrantMissingFields)) {
    await tokenError(await send(endpoint, grantType), 400, 'invalid_request', 'Missing parameters: ' + required);
    if (grantType !== 'authorization_code') {
      const response = await send(gateway, grantType);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: 'Bad grant type' });
    }
  }
  await tokenError(await send(endpoint, 'client_credentials'), 400, 'unauthorized_client',
    'The authenticated client is not authorized to use this authorization grant type');
  await tokenError(await send(endpoint, 'iwa:ntlm'), 400, 'invalid_request', 'Unsupported grant_type value');
  for (const scope of [undefined, '', generalProfileScope, 'openid', 'urn:synthetic:unauthorized']) {
    const response = await send(gateway, 'client_credentials', scope);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('Content-Type'), 'application/json');
    assert.deepEqual(await response.json(), { error: 'Bad scope' });
  }
});

test('a usable code follows the staging method and encoding matrix on both token routes', async () => {
  const harness = setup();
  const gateway = providerOrigin + exchangePath;
  const tokenKeys = ['access_token', 'expires_in', 'id_token', 'scope', 'token_type'];
  const { cookie } = await authorize(harness, 'sop3');
  const scope = 'openid ' + generalProfileScope;
  for (const [target, method, placement, encoding, status] of [
    [gateway, 'POST', 'query', 'none', 200],
    [gateway, 'POST', 'query', 'multipart-header', 200],
    [gateway, 'POST', 'body', 'form', 200],
    [gateway, 'POST', 'body', 'multipart', 200],
    [gateway, 'POST', 'query', 'multipart', 200],
    [gateway, 'POST', 'body', 'json', 400],
    [gateway, 'POST', 'query', 'json', 500],
    [gateway, 'GET', 'query', 'none', 200],
    [gateway, 'HEAD', 'query', 'none', 200],
    [gateway, 'OPTIONS', 'query', 'none', 200],
    [gateway, 'DELETE', 'query', 'none', 200],
    [gateway, 'PUT', 'body', 'form', 200],
    [gateway, 'PATCH', 'body', 'form', 200],
    [endpoint, 'POST', 'body', 'json', 200],
    [endpoint, 'POST', 'query', 'json', 200],
    [endpoint, 'POST', 'body', 'multipart', 415],
  ] as const) {
    const start = harness.client.authorize('transfer-' + method);
    start.searchParams.set('scope', scope);
    const identity = new URL((await harness.send(start)).headers.get('Location')!);
    const callback = new URL((await harness.send(identity, { headers: { Cookie: cookie } })).headers.get('Location')!);
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const fields = { ...fakeGrant, code };
    const bodyFields = placement === 'body' ? fields : {};
    const requestUrl = new URL(target);
    if (placement === 'query') requestUrl.search = String(new URLSearchParams(fields));
    const headers = new Headers({ Authorization: authorization });
    let body: RequestInit['body'];
    if (encoding === 'multipart-header') headers.set('Content-Type', 'multipart/form-data');
    if (encoding === 'form') body = new URLSearchParams(bodyFields);
    if (encoding === 'multipart') {
      const form = new FormData();
      for (const [name, value] of Object.entries({ marker: 'synthetic', ...bodyFields })) form.append(name, value);
      body = form;
    }
    if (encoding === 'json') {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(bodyFields);
    }
    const result = await harness.send(requestUrl, { headers, method, ...(body !== undefined && { body }) });
    assert.equal(result.status, status, `${requestUrl.pathname} ${method} with ${placement} and ${encoding}`);
    assert.equal(result.headers.get('Cache-Control'), status === 200 && target === endpoint ? 'no-store' : null);
    assert.equal(result.headers.get('Pragma'), status === 200 && target === endpoint ? 'no-cache' : null);
    assert.equal(result.headers.get('Allow'), null);
    if (status === 200) {
      assert.equal(result.headers.get('Content-Type'), 'application/json');
      if (method === 'HEAD') {
        assert.equal(await result.text(), '');
        const reused = await harness.send(gateway, {
          method: 'POST', headers, body: new URLSearchParams(fields),
        });
        await tokenError(reused, 400, 'invalid_grant', staging.authenticationErrors.inactiveGrant.description);
      } else assert.deepEqual(Object.keys(await result.json() as object).sort(), tokenKeys);
    } else if (status === 400) {
      assert.equal(result.headers.get('Content-Type'), 'application/json');
      assert.deepEqual(await result.json(), { error: 'Bad grant type' });
    } else {
      assert.equal(result.headers.get('Content-Type'), status === 500 ? 'text/plain; charset=utf-8' : null);
      assert.equal(await result.text(), '');
    }
  }
});

test('token and introspection endpoints distinguish the staged Basic scheme formats', async () => {
  const harness = setup();
  const wire = staging.authenticationBasicSchemes;
  const credential = authorization.slice('Basic '.length);
  for (const [origin, tokenPath, introspectionPath] of [
    [providerOrigin, '/idshub/token', '/idshub/introspect'],
    [identityProviderOrigin, '/oauth2/token', '/oauth2/introspect'],
  ] as const) {
    const request = (path: string, value: string, form: Record<string, string>) => harness.send(new URL(path, origin), {
      method: 'POST', headers: { Authorization: value }, body: new URLSearchParams(form),
    });
    await tokenError(await request(tokenPath, authorization, fakeGrant), 400, 'invalid_grant', invalidCode);
    const recognized = await request(introspectionPath, authorization, { token: 'synthetic-unissued' });
    assert.equal(recognized.status, 200);
    assert.deepEqual(await recognized.json(), { active: false });

    for (const prefix of wire.rejected) {
      const value = prefix + credential;
      const token = await request(tokenPath, value, fakeGrant);
      assert.equal(token.status, wire.tokenStatus);
      assert.equal(token.headers.get('Content-Type'), wire.tokenContentType);
      assert.equal(token.headers.get('WWW-Authenticate'), null);
      assert.equal(token.headers.get('Cache-Control'), null);
      const diagnostic = await token.text();
      assert.ok(diagnostic);
      assert.throws(() => JSON.parse(diagnostic), SyntaxError);
      assert.ok(!diagnostic.includes(credential));

      const introspection = await request(introspectionPath, value, { token: 'synthetic-unissued' });
      assert.equal(introspection.status, wire.introspectionStatus);
      assert.equal(introspection.headers.get('Content-Type'), 'application/json;charset=UTF-8');
      assert.equal(introspection.headers.get('WWW-Authenticate'), 'Bearer realm=stg-ids.uaepass.ae');
      const payload = await introspection.json() as { code: number; description: string; message: string; traceId: string };
      assert.deepEqual(Object.keys(payload).sort(), ['code', 'description', 'message', 'traceId']);
      assert.equal(payload.code, 401);
      assert.equal(payload.message, 'Unauthorized');
      assert.equal(payload.description, prefix === 'Basic  ' ? wire.introspectionSpacingError : wire.unsupportedIntrospectionScheme);
      assert.equal(typeof payload.traceId, 'string');
    }
  }
});

test('both token routes revoke a code on callback mismatch and keep it usable on input and client errors', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const wrongRedirect = auth.redirectUri + '/unregistered';
  const { redirectMismatch, expiredGrant } = staging.authenticationErrors;
  const cases: [string, (form: URLSearchParams, headers: Headers) => void, number, string, string][] = [
    ['wrong callback', (form) => form.set('redirect_uri', wrongRedirect), 400, 'invalid_grant', redirectMismatch.description],
    ['missing callback', (form) => form.delete('redirect_uri'), 400, 'invalid_request', 'Missing parameters: redirect_uri'],
    ['duplicate callback', (form) => form.append('redirect_uri', wrongRedirect), 400, 'invalid_request', repeatedFields],
    ['duplicate code', (form) => form.append('code', 'synthetic-unissued'), 400, 'invalid_request', repeatedFields],
    ['missing Basic', (_form, headers) => headers.delete('Authorization'), 401, 'invalid_client', 'Unsupported Client Authentication Method!'],
    ['incorrect Basic', (_form, headers) => headers.set('Authorization', basic(auth.clientId, 'wrong-secret')), 401, 'invalid_client', 'Client credentials are invalid.'],
    ['unknown Basic client', (_form, headers) => headers.set('Authorization', basic('synthetic-unknown-client', 'wrong-secret')),
      401, 'invalid_client', 'A valid OAuth client could not be found for client_id: synthetic-unknown-client'],
  ];
  for (const url of [providerOrigin + exchangePath, endpoint]) {
    for (const [label, mutate, status, error, description] of cases) {
      const start = harness.client.authorize(label);
      start.searchParams.set('prompt', 'none');
      const identity = new URL((await harness.send(start)).headers.get('Location')!);
      const callback = new URL((await harness.send(identity, { headers: { Cookie: cookie } })).headers.get('Location')!);
      const code = callback.searchParams.get('code');
      assert.ok(code);
      const valid = { ...fakeGrant, code };
      const invalid = new URLSearchParams(valid);
      const headers = new Headers({ Authorization: authorization });
      mutate(invalid, headers);
      await tokenError(await harness.send(url, { method: 'POST', headers, body: invalid }), status, error, description,
        status === 401 ? tokenClientChallenge : null);

      const retry = await harness.send(url, {
        method: 'POST', headers: { Authorization: authorization }, body: new URLSearchParams(valid),
      });
      if (error === 'invalid_grant') await tokenError(retry, 400, 'invalid_grant', expiredGrant.description);
      else {
        assert.equal(retry.status, 200, label);
        assert.equal(typeof (await retry.json() as TokenResponse).access_token, 'string');
      }
    }
  }
});

test('authorization codes are bound to their exact HTTP or HTTPS callback even when both are registered', async () => {
  const httpCallback = auth.redirectUri;
  const httpsCallback = new URL(httpCallback);
  httpsCallback.protocol = 'https:';
  const encodedCallback = httpCallback + '?flow=reset%20profile&source=demo';
  const reencodedCallback = new URL(encodedCallback);
  reencodedCallback.search = reencodedCallback.searchParams.toString();
  assert.notEqual(reencodedCallback.href, encodedCallback);
  assert.deepEqual([...reencodedCallback.searchParams], [...new URL(encodedCallback).searchParams]);
  const harness = setup({ additionalCallbacks: { signIn: [httpsCallback.href, encodedCallback, reencodedCallback.href] } });
  const { cookie } = await authorize(harness, 'sop3');
  const { redirectMismatch, expiredGrant } = staging.authenticationErrors;

  async function issueCode(redirectUri: string) {
    const start = harness.client.authorize('exact-callback-state');
    start.searchParams.set('redirect_uri', redirectUri);
    start.searchParams.set('scope', generalProfileScope);
    start.searchParams.set('prompt', 'none');
    const entry = await harness.send(start);
    assert.equal(entry.status, 302);
    const identity = new URL(entry.headers.get('Location')!);
    assert.equal(identity.searchParams.get('redirect_uri'), redirectUri);
    const passive = await harness.send(identity, { headers: { Cookie: cookie } });
    assert.equal(passive.status, 302);
    const callback = new URL(passive.headers.get('Location')!);
    assert.ok(callback.href.startsWith(redirectUri + (new URL(redirectUri).search ? '&' : '?')));
    assert.equal(callback.searchParams.get('state'), 'exact-callback-state');
    const code = callback.searchParams.get('code');
    assert.ok(code);
    return code;
  }

  for (const [url, original, swapped] of [
    [providerOrigin + exchangePath, httpCallback, httpsCallback.href],
    [endpoint, httpsCallback.href, httpCallback],
    [providerOrigin + exchangePath, encodedCallback, reencodedCallback.href],
    [endpoint, encodedCallback, reencodedCallback.href],
  ] as const) {
    const exchange = (code: string, redirectUri: string) => harness.send(url, {
      method: 'POST', headers: { Authorization: authorization },
      body: new URLSearchParams({ ...fakeGrant, code, redirect_uri: redirectUri }),
    });
    const code = await issueCode(original);
    await tokenError(await exchange(code, swapped), redirectMismatch.status, redirectMismatch.error, redirectMismatch.description);
    await tokenError(await exchange(code, original), expiredGrant.status, expiredGrant.error, expiredGrant.description);

    const fresh = await exchange(await issueCode(original), original);
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get('Content-Type'), 'application/json');
    const token = await fresh.json() as TokenResponse;
    assert.deepEqual(Object.keys(token), staging.authenticationToken.scopedFieldOrder);
    assert.ok(token.access_token);
    assert.equal(token.scope, generalProfileScope);
  }
});

test('identity and gateway exchange use one code store and issue tokens for the same subject', async () => {
  const harness = setup();
  const scopes = ['openid', generalProfileScope];
  const { code } = await authorize(harness, 'sop3', scopes);
  const identityExchange = (code: string) => harness.send(endpoint, {
    method: 'POST', headers: { Authorization: authorization }, body: new URLSearchParams({ ...fakeGrant, code }),
  });
  const identity = await identityExchange(code);
  assert.equal(identity.status, 200);
  const identityTokens = await identity.json() as TokenResponse & { id_token: string };
  assert.ok(identityTokens.access_token);
  assert.equal(identityTokens.id_token.split('.').length, 3);
  assert.equal(identityTokens.scope, scopes.join(' '));

  const gatewayExchange = (code: string) => harness.send(
    new URL(exchangePath + '?' + new URLSearchParams({ ...fakeGrant, code }), providerOrigin),
    { method: 'POST', headers: { Authorization: authorization } },
  );
  await tokenError(await gatewayExchange(code), 400, 'invalid_grant', staging.authenticationErrors.inactiveGrant.description);
  const fresh = await authorize(harness, 'sop3', scopes);
  const gateway = await gatewayExchange(fresh.code);
  assert.equal(gateway.status, 200);
  const gatewayTokens = await gateway.json() as TokenResponse & { id_token: string };
  assert.equal(gatewayTokens.access_token, identityTokens.access_token);
  assert.notEqual(gatewayTokens.id_token, identityTokens.id_token);
  const identityRetry = await identityExchange(fresh.code);
  assert.equal(identityRetry.headers.get('Cache-Control'), null);
  assert.equal(identityRetry.headers.get('Pragma'), null);
  await tokenError(identityRetry, 400, 'invalid_grant', staging.authenticationErrors.inactiveGrant.description);
});
