import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityProviderOrigin } from '../../src/index.js';
import { basicCredentials } from '../../src/shared/http.js';
import { hiddenInputs } from '../support/browser-auth.js';
import { appOrigin, auth, authorize, type Harness, setup, type TokenResponse } from '../support/contract.js';
import { personas } from '../support/fixtures.js';

const face = { clientId: 'face', clientSecret: 'synthetic-face', redirectUri: appOrigin + '/face' };
const idn = personas.sop2.profile.idn;

function location(response: Response) {
  assert.equal(response.status, 302);
  return new URL(response.headers.get('location')!);
}

async function start(h: Harness, url = h.client.authorize('state', face, idn), cookie = '') {
  const identity = location(await h.send(url));
  assert.equal(identity.origin, identityProviderOrigin);
  return h.send(identity, { headers: { Cookie: cookie } });
}

async function phone(h: Harness, response: Response) {
  assert.equal(response.status, 200);
  const html = await response.text();
  const { challenge } = hiddenInputs(html);
  assert.ok(challenge);
  const decide = (decision: string) => h.send(identityProviderOrigin + '/_simulator/face-verification', {
    method: 'POST', body: new URLSearchParams({ challenge, decision }),
  });
  return { html, decide };
}

test('face authorization requires its own client, exact callback and a known synthetic IDN', async () => {
  assert.throws(() => setup({ faceVerification: auth }), TypeError);
  assert.throws(() => setup({ faceVerification: { ...face, clientSecret: '' } }), TypeError);
  assert.throws(() => setup({ faceVerification: { ...face, redirectUri: 'https://example.test/' } }), TypeError);
  assert.equal(location(await start(setup())).pathname, '/authenticationendpoint/oauth2_error.do');
  const h = setup({ faceVerification: face });
  const wrong = h.client.authorize('state', { ...face, redirectUri: auth.redirectUri }, idn);
  assert.equal(location(await start(h, wrong)).pathname, '/authenticationendpoint/oauth2_error.do');
  for (const username of [undefined, 'sop2', personas.sop2.profile.sub, '784190000000099', '784-190000000002']) {
    const url = h.client.authorize('state', face, username);
    const callback = location(await start(h, url));
    assert.equal(callback.origin + callback.pathname, face.redirectUri);
    assert.deepEqual(Object.fromEntries(callback.searchParams), { error: 'invalid_request', state: 'state' });
  }
  const duplicate = h.client.authorize('state', face, idn);
  duplicate.searchParams.append('username', personas.sop3.profile.idn);
  assert.equal((await h.send(duplicate)).status, 400);
  const identity = location(await h.send(h.client.authorize('state', face, idn)));
  const repeated = await h.send(identity, {
    method: 'POST', body: new URLSearchParams({ username: personas.sop3.profile.idn }),
  });
  assert.equal(repeated.status, 400);
  for (const [field, value] of [['prompt', 'none'], ['scope', 'openid'], ['state', ''], ['response_type', 'token']] as const) {
    const url = h.client.authorize('state', face, idn);
    url.searchParams.set(field, value);
    assert.equal(location(await start(h, url)).searchParams.get('error'), 'invalid_request');
  }
});

test('a face decision needs no login, supports Arabic, expires and cannot be replayed', async () => {
  const h = setup({ faceVerification: face });
  for (const [decision, error] of [['fail', 'verification_failed'], ['cancel', 'access_denied'], ['approve', 'verification_expired']] as const) {
    const url = h.client.authorize('state', face, '784-1900-0000000-2');
    url.searchParams.set('ui_locales', 'ar');
    url.searchParams.set('acr_values', 'urn:digitalid:authentication:flow:mobileondevice');
    const { html, decide } = await phone(h, await start(h, url));
    assert.match(html, /lang="ar" dir="rtl"/);
    assert.match(html, /التحقق من الوجه/);
    assert.ok(!html.includes(idn));
    if (decision === 'approve') h.advance(300_000);
    const callback = location(await decide(decision));
    assert.deepEqual(Object.fromEntries(callback.searchParams), { state: 'state', error });
    assert.equal((await decide('approve')).status, 400);
  }
  const fresh = await phone(h, await start(h));
  assert.ok(location(await fresh.decide('approve')).searchParams.has('code'));
});

test('starting another challenge preserves a single expired callback for one hour', async () => {
  const h = setup({ faceVerification: face, auth: { ...auth, browserWaitSeconds: 1 } });
  const old = await phone(h, await start(h));
  const abandoned = await phone(h, await start(h));
  h.advance(1_000);
  const fresh = await phone(h, await start(h, h.client.authorize('fresh', face, idn)));
  const expired = location(await old.decide('approve'));
  assert.deepEqual(Object.fromEntries(expired.searchParams), { state: 'state', error: 'verification_expired' });
  assert.equal((await old.decide('approve')).status, 400);
  const approved = location(await fresh.decide('approve'));
  assert.equal(approved.searchParams.get('state'), 'fresh');
  assert.ok(approved.searchParams.has('code'));
  h.advance(3_600_000);
  assert.equal((await abandoned.decide('approve')).status, 400);
});

test('SSO still prompts for a face and codes and tokens stay with the issuing client', async () => {
  const h = setup({ faceVerification: face });
  const login = await authorize(h, 'sop2', ['urn:uae:digitalid:profile:general']);
  const { decide } = await phone(h, await start(h, undefined, login.cookie));
  const callback = location(await decide('approve'));
  assert.equal(callback.searchParams.get('state'), 'state');
  const code = callback.searchParams.get('code');
  assert.ok(code);
  assert.equal((await decide('approve')).status, 400);

  const exchange = (value: string, client: typeof face, redirect = client.redirectUri) => {
    const query = new URLSearchParams({ code: value, grant_type: 'authorization_code', redirect_uri: redirect });
    return h.send('/idshub/token?' + query, { method: 'POST', headers: {
      Authorization: basicCredentials(client.clientId, client.clientSecret), 'Content-Type': 'multipart/form-data',
    } });
  };
  assert.equal((await exchange(code, auth, face.redirectUri)).status, 400);
  assert.equal((await exchange(login.code, face, auth.redirectUri)).status, 400);
  assert.equal((await exchange(code, { ...face, clientSecret: 'wrong' })).status, 401);
  const loginToken = await (await exchange(login.code, auth)).json() as TokenResponse;
  const faceToken = await (await exchange(code, face)).json() as TokenResponse;
  assert.ok(faceToken.access_token && loginToken.access_token && faceToken.access_token !== loginToken.access_token);
  const introspection = await h.send('/idshub/introspect?' + new URLSearchParams({ token: faceToken.access_token }), {
    method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
  });
  assert.deepEqual(await introspection.json(), { active: false });
  assert.equal((await exchange(code, face)).status, 400);
  const next = await phone(h, await start(h, undefined, login.cookie));
  const secondCode = location(await next.decide('approve')).searchParams.get('code');
  assert.ok(secondCode && secondCode !== code);
  assert.equal((await exchange(secondCode, face, auth.redirectUri)).status, 400);
});
