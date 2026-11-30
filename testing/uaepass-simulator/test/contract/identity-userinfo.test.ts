import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityProviderOrigin } from '../../src/index.js';
import { authorize, exchangeAt, setup, type TokenResponse } from '../support/contract.js';
import { staging } from '../support/fixtures.js';

const endpoint = new URL('/oauth2/userinfo', identityProviderOrigin);
const unissuedToken = 'synthetic-unissued-token';

async function assertIdentityError(response: Response, status: 400 | 401, description: string) {
  const error = status === 400 ? 'invalid_request' : 'invalid_token';
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Content-Type'), 'application/json');
  assert.equal(response.headers.get('WWW-Authenticate'), `Bearer error="${error}"`);
  assert.equal(response.headers.get('Cache-Control'), null);
  assert.equal(response.headers.get('Pragma'), null);
  const fields = await response.json() as Record<string, string>;
  assert.deepEqual(Object.keys(fields), ['error_description', 'error']);
  assert.deepEqual(fields, { error, error_description: description });
}

test('identity UserInfo distinguishes missing headers, malformed bearer syntax, and unissued tokens', async () => {
  const harness = setup();
  await assertIdentityError(await harness.send(endpoint), 400, 'Authorization or Content-Type header is missing');
  await assertIdentityError(await harness.send(endpoint, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }),
    400, 'Authorization header is missing');

  for (const authorization of ['', 'Basic c3ludGhldGljOmZpeHR1cmU=', 'Bearer', `bearer ${unissuedToken}`, `Bearer\t${unissuedToken}`]) {
    await assertIdentityError(await harness.send(endpoint, { headers: { Authorization: authorization } }), 400, 'Bearer token missing');
  }
  for (const method of ['GET', 'POST']) {
    await assertIdentityError(await harness.send(endpoint, { method, headers: { Authorization: `Bearer ${unissuedToken}` } }),
      401, 'Access token validation failed');
  }
  await assertIdentityError(await harness.send(endpoint, { headers: { Authorization: `Bearer ${unissuedToken} extra` } }),
    401, 'Access token validation failed');

  const head = await harness.send(endpoint, { method: 'HEAD' });
  assert.equal(head.status, 400);
  assert.equal(head.headers.get('Content-Type'), 'application/json');
  assert.equal(head.headers.get('WWW-Authenticate'), 'Bearer error="invalid_request"');
  assert.equal(await head.text(), '');
  const gateway = await harness.send('/idshub/userinfo');
  assert.equal(gateway.status, 204);
  assert.equal(gateway.headers.get('WWW-Authenticate'), null);
});

test('identity UserInfo handles the staged charset and form-type variants', async () => {
  const harness = setup();
  const type = 'application/x-www-form-urlencoded';
  const body = new URLSearchParams({ access_token: unissuedToken });
  const submit = (contentType: string) => harness.send(endpoint, {
    method: 'POST', body, headers: { 'Content-Type': contentType },
  });
  for (const contentType of [
    type + '; charset=UTF-8', type + ' ; charset=UTF-8', type + '; charset="UTF-8"',
    type + '; charset=ISO-8859-1', type + '; charset=',
  ]) await assertIdentityError(await submit(contentType), 401, 'Access token validation failed');
  await assertIdentityError(await submit(type.toUpperCase() + '; charset=UTF-8'), 400, 'Content-Type header is wrong');
  await assertIdentityError(await submit('application/json; charset='), 400, 'Content-Type header is wrong');

  for (const [method, contentType, credential] of [
    ['GET', type, undefined], ['HEAD', type, `Bearer ${unissuedToken}`],
    ['OPTIONS', type, `Bearer ${unissuedToken}`], ['POST', 'text/plain', `Bearer ${unissuedToken}`],
    ['POST', 'application/json', undefined],
  ] as const) {
    const response = await harness.send(endpoint, { method, headers: {
      'Content-Type': contentType + '; charset=synthetic-unknown', ...(credential && { Authorization: credential }),
    } });
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('Content-Type'), 'text/html;charset=utf-8');
    assert.equal(response.headers.get('WWW-Authenticate'), null);
    assert.equal(response.headers.get('Allow'), null);
    const rendered = await response.text();
    if (method === 'HEAD') assert.equal(rendered, '');
    else assert.match(rendered, /<title>HTTP Status 500 – Internal Server Error<\/title>/);
  }
});

test('identity UserInfo supports POST form tokens and gives Authorization precedence', async () => {
  const harness = setup();
  const body = new URLSearchParams({ access_token: unissuedToken });
  await assertIdentityError(await harness.send(endpoint, { method: 'POST', body }), 401, 'Access token validation failed');
  await assertIdentityError(await harness.send(endpoint, { method: 'POST', body: new URLSearchParams() }),
    401, 'Access token validation failed');
  await assertIdentityError(await harness.send(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ access_token: unissuedToken }),
  }), 400, 'Content-Type header is wrong');
  await assertIdentityError(await harness.send(endpoint, { method: 'POST', headers: { Authorization: 'Basic fixture' }, body }),
    400, 'Bearer token missing');
  const query = new URL(endpoint);
  query.searchParams.set('access_token', unissuedToken);
  await assertIdentityError(await harness.send(query), 400, 'Authorization or Content-Type header is missing');

  const blank = await harness.send(endpoint, { method: 'POST', body: new URLSearchParams({ access_token: '' }) });
  assert.equal(blank.status, 500);
  assert.equal(blank.headers.get('Content-Type'), 'text/html;charset=utf-8');
  assert.equal(blank.headers.get('WWW-Authenticate'), null);
  assert.match(await blank.text(), /<h1>Internal Server Error<\/h1>/);
});

test('identity UserInfo resolves simulator tokens and their scopes until the token expires', async () => {
  const harness = setup();
  const { code } = await authorize(harness, 'visitor-sop3');
  const expected = await harness.client.exchange(code);
  const { access_token: token, expires_in: lifetime } = await exchangeAt(harness, 0).response.json() as TokenResponse;
  const byHeader = () => harness.send(endpoint, { headers: { Authorization: `Bearer ${token}` } });
  const byForm = () => harness.send(endpoint, { method: 'POST', body: new URLSearchParams({ access_token: token }) });
  for (const response of [await byHeader(), await byForm()]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'application/json');
    assert.equal(response.headers.get('WWW-Authenticate'), null);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Pragma'), 'no-cache');
    assert.deepEqual(await response.json(), expected);
  }
  harness.advance(lifetime * 1_000);
  for (const response of [await byHeader(), await byForm()]) {
    await assertIdentityError(response, 401, 'Access token validation failed');
  }
});

test('the gateway and identity methods match the active Android SOP3 UserInfo responses', async () => {
  const harness = setup();
  const { code } = await authorize(harness, 'sop3');
  const expected = await harness.client.exchange(code);
  const { access_token: token } = await exchangeAt(harness, 0).response.json() as TokenResponse;
  const headers = { Authorization: `Bearer ${token}` };
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE']) {
    const gateway = await harness.send('/idshub/userinfo', { method, headers });
    assert.equal(gateway.status, 200);
    assert.equal(gateway.headers.get('Allow'), null);
    assert.equal(gateway.headers.get('Content-Type'), 'application/json');
    if (method === 'HEAD') assert.equal(await gateway.text(), '');
    else assert.deepEqual(await gateway.json(), expected);

    const direct = await harness.send(endpoint, { method, headers });
    if (['OPTIONS', 'PUT', 'DELETE'].includes(method)) {
      assert.equal(direct.status, method === 'OPTIONS' ? 200 : 405);
      assert.equal(direct.headers.get('Allow'), 'POST,GET,OPTIONS,HEAD');
      assert.equal(direct.headers.get('Content-Type'), null);
      assert.equal(await direct.text(), '');
    } else {
      assert.equal(direct.status, 200);
      assert.equal(direct.headers.get('Allow'), null);
      assert.equal(direct.headers.get('Content-Type'), 'application/json');
      assert.equal(direct.headers.get('Cache-Control'), 'no-store');
      assert.equal(direct.headers.get('Pragma'), 'no-cache');
      if (method === 'HEAD') assert.equal(await direct.text(), '');
      else assert.deepEqual(await direct.json(), expected);
    }
  }
  const form = await harness.send(endpoint, { method: 'POST', body: new URLSearchParams({ access_token: token }) });
  assert.equal(form.status, 200);
  assert.deepEqual(await form.json(), expected);
});

test('active UserInfo uses the exact bearer prefix and the first identity form field', async () => {
  const harness = setup();
  const { code } = await authorize(harness, 'sop3');
  const expected = await harness.client.exchange(code);
  const { access_token: token } = await exchangeAt(harness, 0).response.json() as TokenResponse;
  const form = (...values: string[]) => new URLSearchParams(values.map((value): [string, string] => ['access_token', value]));
  const withQuery = new URL(endpoint);
  withQuery.searchParams.set('access_token', token);
  const invalid = 'Access token validation failed';
  const cases = [
    [form(token, unissuedToken), undefined, 200], [form(token, ''), undefined, 200],
    [form('', token), undefined, 401], [form(unissuedToken, token), undefined, 401],
    [form(token), `Bearer ${unissuedToken}`, 401], [form(unissuedToken), `Bearer ${token}`, 200],
  ] as const;
  for (const [body, Authorization, status] of cases) {
    const response = await harness.send(endpoint, { method: 'POST', body, ...(Authorization && { headers: { Authorization } }) });
    if (status === 401) await assertIdentityError(response, 401, invalid);
    else assert.deepEqual(await response.json(), expected);
  }
  const formType = 'application/x-www-form-urlencoded';
  const queryOnly = await harness.send(withQuery, { method: 'POST', headers: { 'Content-Type': formType } });
  await assertIdentityError(queryOnly, 401, invalid);
  assert.equal((await harness.send(withQuery, { method: 'POST', body: form('') })).status, 500);
  for (const path of [endpoint, '/idshub/userinfo']) {
    for (const [Authorization, status] of [
      [`Bearer  ${token}`, 401], [`Bearer\t${token}`, 400], [`bearer ${token}`, 400],
    ] as const) {
      const response = await harness.send(path, { headers: { Authorization } });
      assert.equal(response.status, status);
      assert.equal((await response.json() as { error_description: string }).error_description, status === 401 ? invalid : 'Bearer token missing');
    }
    const valid = await harness.send(path, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/xml' } });
    assert.equal(valid.headers.get('Content-Type'), 'application/json');
    assert.deepEqual(await valid.json(), expected);
  }
});

test('gateway UserInfo reproduces the observed unauthenticated request-body response shapes', async () => {
  const harness = setup();
  const target = '/idshub/userinfo';
  const formType = 'application/x-www-form-urlencoded';
  const post = (contentType: string, body?: string) => harness.send(target, {
    method: 'POST', headers: { 'Content-Type': contentType }, ...(body && { body }),
  });
  for (const contentType of [formType, formType + '; charset=synthetic-unknown']) {
    const absent = await post(contentType);
    assert.equal(absent.status, 204);
    assert.equal(absent.headers.get('Content-Type'), contentType);
    assert.equal(await absent.text(), '');
  }
  const multipart = new FormData();
  multipart.set('note', 'synthetic');
  async function assertFormFailure(denied: Response) {
    assert.equal(denied.status, 500);
    assert.equal(denied.headers.get('Content-Type'), 'application/json; charset=utf-8');
    const error = await denied.json() as Record<string, string>;
    assert.deepEqual(Object.keys(error), ['details', 'stack']);
    assert.equal(typeof error.details, 'string');
    assert.equal(typeof error.stack, 'string');
  }
  await assertFormFailure(await harness.send(target, { method: 'POST', body: multipart }));
  for (const charset of ['UTF-8', '"UTF-8"', 'ISO-8859-1', 'synthetic-unknown', '']) {
    await assertFormFailure(await post(formType + '; charset=' + charset, 'access_token=' + unissuedToken));
  }
  for (const [contentType, body] of [
    [formType.toUpperCase(), 'note=synthetic'], [formType + ' ; charset=UTF-8', 'note=synthetic'],
    ['application/json', '{"note":"synthetic"}'], ['application/json ; charset=UTF-8', '{"note":"synthetic"}'],
    ['application/json; charset=synthetic-unknown', '{"access_token":"synthetic"}'],
    ['application/json; charset=', '{"access_token":"synthetic"}'],
    ['APPLICATION/JSON; charset=UTF-8', '{"note":"synthetic"}'], ['text/plain', 'synthetic'], ['application/octet-stream', 'synthetic'],
  ] as const) {
    const echoed = await post(contentType, body);
    assert.equal(echoed.status, 200);
    assert.equal(echoed.headers.get('Content-Type'), contentType);
    assert.equal(await echoed.text(), body);
  }
  for (const charset of ['', 'synthetic-unknown']) {
    const response = await harness.send(target, { method: 'POST', headers: {
      Authorization: `Bearer ${unissuedToken}`, 'Content-Type': formType + '; charset=' + charset,
    } });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('Content-Type'), 'application/json');
    assert.equal(response.headers.get('WWW-Authenticate'), null);
    assert.deepEqual(Object.entries(await response.json() as object), [
      ['error_description', 'Access token validation failed'], ['error', 'invalid_token'],
    ]);
  }
});

test('gateway UserInfo echoes raw bytes even without Content-Type', async () => {
  const { send } = setup();
  const target = '/idshub/userinfo';
  const { empty, untaggedBody, typedBody } = staging.gatewayUnauthenticatedUserInfo;
  const body = new Uint8Array([0x73, 0x79, 0x6e, 0x00, 0x74, 0x68, 0x80, 0xff]);
  const noBody = await send(target, { method: 'POST', body: new Uint8Array() });
  assert.equal(noBody.status, empty.status);
  assert.equal(noBody.headers.get('Content-Type'), empty.headers['content-type']);
  assert.equal((await noBody.arrayBuffer()).byteLength, 0);

  for (const method of untaggedBody.methods) {
    const echoed = await send(target, { method, body });
    assert.equal(echoed.status, untaggedBody.status, method);
    for (const [name, value] of Object.entries(untaggedBody.headers)) {
      assert.equal(echoed.headers.get(name), value, method);
    }
    assert.deepEqual(new Uint8Array(await echoed.arrayBuffer()), body, method);
  }

  for (const contentType of typedBody.contentTypes) {
    const echoed = await send(target, { method: typedBody.method, headers: { 'Content-Type': contentType }, body });
    assert.equal(echoed.status, typedBody.status, contentType);
    assert.equal(echoed.headers.get('Content-Type'), contentType);
    assert.deepEqual(new Uint8Array(await echoed.arrayBuffer()), body, contentType);
  }
});
