import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserAcr } from '../../src/protocol/auth.js';
import { basicCredentials } from '../../src/shared/http.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../support/browser-auth.js';
import { appOrigin, auth, authorize, uuid, setup, openLogin, redirectTo, submitAuthentication, signingBrowser, authorizationContract, authorizationErrors, assertPassiveRequestCookies, assertProviderAuthorizationError } from '../support/contract.js';
import { staging } from '../support/fixtures.js';

test('identity authorization negotiates an HTML Accept range before starting sign-in', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  const wire = staging.identityAuthorizationAccept;
  const start = harness.client.authorize('synthetic-html-negotiation');
  const gateway = await harness.send(start, { headers: { Accept: 'application/json' } });
  const identity = redirectTo(gateway, entry, entry.origin);
  const formType = 'application/x-www-form-urlencoded';
  const get = (accept: string, url = identity) => harness.send(url, { headers: { Accept: accept } });

  for (const accept of wire.compatible) {
    const response = await get(accept);
    redirectTo(response, { status: 302, path: login.path }, entry.origin);
    assert.deepEqual([...response.headers.keys()], ['location'], accept);
    assert.equal(await response.text(), '');
  }
  const post = (accept: string, type: string, fields = identity.searchParams) => harness.send(new URL(entry.path, entry.origin), {
    method: 'POST', headers: { Accept: accept, 'Content-Type': type }, body: fields,
  });
  async function assertEmpty(response: Response, status: number, allow: string | null = null) {
    assert.equal(response.status, status);
    assert.deepEqual([...response.headers], allow ? [['allow', allow]] : []);
    assert.equal(await response.text(), '');
  }
  for (const accept of wire.incompatible) await assertEmpty(await get(accept), 406);
  const invalidClient = new URL(identity);
  invalidClient.searchParams.set('client_id', 'synthetic-unregistered');
  await assertEmpty(await get('application/json', invalidClient), 406);
  const supportedPost = await post('text/html', formType);
  redirectTo(supportedPost, { status: 302, path: login.path }, entry.origin);
  assert.deepEqual([...supportedPost.headers.keys()], ['location']);
  assert.equal(await supportedPost.text(), '');
  await assertEmpty(await post('application/json', formType), 406);
  await assertEmpty(await post('application/json', formType + ' ; charset=UTF-8'), 406);
  await assertEmpty(await post('application/json', 'text/plain'), 415);
  const unsupportedCharset = await post('application/json', formType + '; charset=unknown-encoding');
  assert.equal(unsupportedCharset.status, 500);
  assert.equal(unsupportedCharset.headers.get('Content-Type'), 'text/html;charset=utf-8');

  const acceptJson = { Accept: 'application/json' };
  await assertEmpty(await harness.send(identity, { method: 'HEAD', headers: acceptJson }), 406);
  await assertEmpty(await harness.send(identity, { method: 'OPTIONS', headers: acceptJson }), 200, 'POST,GET,OPTIONS,HEAD');
  await assertEmpty(await harness.send(identity, { method: 'PUT', headers: acceptJson }), 405, 'POST,GET,OPTIONS,HEAD');
  const head = await harness.send(identity, { method: 'HEAD', headers: { Accept: 'text/html' } });
  const headCallback = redirectTo(head, { status: 302 }, appOrigin);
  assert.equal(headCallback.searchParams.get('error'), 'invalid_request');
  assert.equal(await head.text(), '');

  const browserPage = await get('application/json', new URL(login.path, entry.origin));
  assert.equal(browserPage.status, 200);
  assert.equal(browserPage.headers.get('Content-Type'), 'text/html;charset=UTF-8');

  const passive = new URL(identity);
  passive.searchParams.set('prompt', 'none');
  passive.searchParams.set('response_mode', 'form_post');
  for (const [accept, contentType] of Object.entries(wire.callbackContentTypes)) {
    const result = await get(accept, passive);
    assert.equal(result.status, 200);
    assertPassiveRequestCookies(result);
    assert.equal(result.headers.get('Content-Type'), contentType);
    assert.equal(result.headers.get('Vary'), 'accept-encoding');
    assert.match(await result.text(), /<input type="hidden" name="error" value="login_required">/);
  }
  await assertEmpty(await get('application/json', passive), 406);
  const postCallback = await post('text/html;charset=UTF-8', formType, passive.searchParams);
  assert.equal(postCallback.status, 200);
  assertPassiveRequestCookies(postCallback);
  assert.equal(postCallback.headers.get('Content-Type'), 'text/html;charset=UTF-8');
  assert.match(await postCallback.text(), /<input type="hidden" name="error" value="login_required">/);
});

test('anonymous authorization preserves response_mode and uses the observed passive callback carriers', async () => {
  const harness = setup();
  const wire = staging.browserAuthentication.anonymousResponseModes;
  const { entry, login } = authorizationContract;
  const state = 'synthetic-response-mode';

  for (const [responseType, modes] of [['code', wire.code], ['code token', wire.hybrid]] as const) {
    for (const mode of modes) {
      const start = harness.client.authorize(state);
      start.searchParams.set('scope', 'openid urn:uae:digitalid:profile:general');
      start.searchParams.set('response_type', responseType);
      if (mode !== null) start.searchParams.set('response_mode', mode);
      const identity = redirectTo(await harness.send(start), entry, entry.origin);
      assert.equal(identity.searchParams.get('response_mode'), mode);
      if (responseType === 'code') {
        const opened = redirectTo(await harness.send(identity), { status: 302, path: login.path }, entry.origin);
        assert.equal(opened.searchParams.get('response_mode'), mode);
      }

      identity.searchParams.set('prompt', 'none');
      const result = await harness.send(identity);
      assertPassiveRequestCookies(result);
      if (mode === 'form_post') {
        assert.equal(result.status, 200);
        assert.equal(result.headers.get('Content-Type'), 'text/html');
        assert.equal(result.headers.get('Vary'), 'accept-encoding');
        const hidden = [...(await result.text()).matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)];
        assert.deepEqual(hidden.map(([, name]) => name), wire.formFieldOrder);
        assert.deepEqual(Object.fromEntries(hidden.map(([, key, value]) => [key, value])), {
          error: 'login_required', error_description: 'Authentication required', state,
        });
      } else {
        const callback = redirectTo(result, { status: 302 }, appOrigin);
        const fields = responseType === 'code' ? callback.searchParams : new URLSearchParams(callback.hash.slice(1));
        if (responseType === 'code') assert.equal(callback.hash, '');
        else assert.equal(callback.search, '');
        assert.deepEqual([...fields.keys()], wire.redirectQueryOrder);
        assert.deepEqual(Object.fromEntries(fields), { error_description: 'Authentication required', state, error: 'login_required' });
        assert.equal(result.headers.get('Content-Type'), null);
        assert.equal(await result.text(), '');
      }
    }
  }
});

test('fresh sign-in preserves fixed callback query fields through authorization and token exchange', async () => {
  const registered = auth.redirectUri + '?flow=reset%20profile&state=fixed-first&flag&state=fixed-second';
  const harness = setup({ additionalCallbacks: { signIn: [registered] } });
  const state = 'synthetic-callback-query';
  const start = harness.client.authorize(state);
  start.searchParams.set('redirect_uri', registered);
  start.searchParams.set('scope', 'openid urn:uae:digitalid:profile:general');

  const passive = new URL(start);
  passive.searchParams.set('prompt', 'none');
  passive.searchParams.set('response_mode', 'form_post');
  const identity = redirectTo(await harness.send(passive), authorizationContract.entry, authorizationContract.entry.origin);
  assert.equal(identity.searchParams.get('redirect_uri'), registered);
  const form = await harness.send(identity);
  assert.equal(form.status, 200);
  assert.equal(form.headers.get('Content-Type'), 'text/html');
  assert.equal(form.headers.get('Vary'), 'accept-encoding');
  const markup = await form.text();
  assert.ok(markup.includes(`method="post" action="${registered.replaceAll('&', '&amp;')}"`));
  assert.match(markup, /<input type="hidden" name="error" value="login_required">/);

  const { html } = await openLogin(harness, start);
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const waiting = redirectTo(selected, { status: 302, path: authorizationContract.waiting.path }, authorizationContract.entry.origin);
  const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
  const decision = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
  const resume = redirectTo(decision, authorizationContract.resume, authorizationContract.entry.origin);
  const callback = redirectTo(await harness.send(resume), { status: 302, path: new URL(registered).pathname }, appOrigin);
  assert.ok(callback.href.startsWith(registered + '&'));
  assert.deepEqual([...callback.searchParams.keys()], ['flow', 'state', 'flag', 'state', 'code', 'session_state', 'state']);
  assert.equal(callback.searchParams.get('flow'), 'reset profile');
  assert.deepEqual(callback.searchParams.getAll('state'), ['fixed-first', 'fixed-second', state]);
  const code = callback.searchParams.get('code');
  assert.ok(code);
  const exchanged = await harness.send('/idshub/token', {
    method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: registered }),
  });
  assert.equal(exchanged.status, 200);
  assert.equal(exchanged.headers.get('Content-Type'), 'application/json');
  const tokens = await exchanged.json() as { access_token?: string; id_token?: string };
  assert.equal(typeof tokens.access_token, 'string');
  assert.equal(typeof tokens.id_token, 'string');
});

test('silent authorization preserves the exact registered callback query in all response modes', async () => {
  const callbacks = [
    'tag=alpha&tag=beta', 'flow=reset%20profile&source=demo', 'flow=reset%2bprofile&source=demo',
    'flow=reset&flag&source=demo', 'flow=%7eprofile&source=demo',
    'state=fixed-first&tag=alpha&state=fixed-second&tag=beta',
    'error=fixed-app-label&error_description=fixed-note&state=fixed-app-state&flow=%7e',
    'flow=reset%2bprofile&st%61te=fixed-app-state',
  ].map(query => auth.redirectUri + '?' + query);
  const harness = setup({ additionalCallbacks: { signIn: callbacks } });
  const state = 'fixed-callback-query-check';
  const entry = authorizationContract.entry;
  for (const registered of callbacks) {
    const start = harness.client.authorize(state);
    start.searchParams.set('redirect_uri', registered);
    start.searchParams.set('prompt', 'none');
    start.searchParams.set('response_mode', 'query');
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    assert.equal(identity.searchParams.get('redirect_uri'), registered);
    const response = await harness.send(identity);
    const callback = redirectTo(response, { status: 302, path: new URL(registered).pathname }, appOrigin);
    assert.ok(callback.href.startsWith(registered + '&'));
    assert.deepEqual([...callback.searchParams].slice([...new URL(registered).searchParams].length), [
      ['error_description', 'Authentication required'], ['state', state], ['error', 'login_required'],
    ]);
    assert.equal(await response.text(), '');

    start.searchParams.set('response_mode', 'form_post');
    const identityForm = redirectTo(await harness.send(start), entry, entry.origin);
    const form = await harness.send(identityForm);
    assert.equal(form.status, 200);
    assert.equal(form.headers.get('Content-Type'), 'text/html');
    assert.equal(form.headers.get('Vary'), 'accept-encoding');
    const markup = await form.text();
    assert.ok(markup.includes(`method="post" action="${registered.replaceAll('&', '&amp;')}"`));
    assert.deepEqual([...markup.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
      .map(([, name, value]) => [name, value]), [
      ['error', 'login_required'], ['error_description', 'Authentication required'], ['state', state],
    ]);

    start.searchParams.set('scope', 'openid urn:uae:digitalid:profile:general');
    start.searchParams.set('response_type', 'code id_token');
    start.searchParams.set('response_mode', 'fragment');
    start.searchParams.set('nonce', 'synthetic-callback-nonce');
    const identityFragment = redirectTo(await harness.send(start), entry, entry.origin);
    const fragment = redirectTo(await harness.send(identityFragment), { status: 302 }, appOrigin);
    assert.ok(fragment.href.startsWith(registered + '#'));
    assert.deepEqual([...new URLSearchParams(fragment.hash.slice(1))], [
      ['error_description', 'Authentication required'], ['state', state], ['error', 'login_required'],
    ]);
  }
});

test('a new sign-in has its own state and context after an unsubmitted login is dismissed', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  const first = await openLogin(harness, harness.client.authorize('first-attempt'));
  assert.equal(first.login.searchParams.get('state'), 'first-attempt');

  const retry = harness.client.authorize('second-attempt');
  const identity = redirectTo(await harness.send(retry), entry, entry.origin);
  const next = redirectTo(await harness.send(identity), login, entry.origin);
  assert.equal(next.searchParams.get('state'), 'second-attempt');
  const context = next.searchParams.get('sessionDataKey');
  assert.match(context ?? '', uuid);
  assert.notEqual(context, first.request);
  const page = await harness.send(next, { headers: { Cookie: first.pageCookie } });
  assert.equal(page.status, 200);
  assert.equal(browserSignInFields(await page.text(), 'sop3').sessionDataKey, context);
});

test('the gateway preserves the observed forwarded Unicode state and nonce values', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  for (const value of staging.gatewayForwardedUnicode) {
    for (const field of ['state', 'nonce']) {
      const start = harness.client.authorize('synthetic-unicode-request');
      start.searchParams.set('scope', 'openid');
      start.searchParams.set(field, value);
      const response = await harness.send(start);
      const identity = redirectTo(response, { status: 302, path: entry.path }, entry.origin);
      assert.equal(identity.searchParams.get(field), value);
      assert.equal(identity.searchParams.get('redirect_uri'), auth.redirectUri);
      assert.equal(response.headers.get('Content-Type'), null);
      assert.equal(response.headers.get('Pragma'), null);
      assert.equal(await response.text(), '');
    }
  }
});

test('identity authorization POST reads form inputs and forwards only authorization fields from the query', async () => {
  const harness = setup();
  const { entry, entryContext } = staging.browserAuthentication;
  const { acrValues, waiting } = staging.nativeAuthentication;
  const start = harness.client.authorize('query-state');
  start.searchParams.set('acr_values', acrValues);
  start.searchParams.set('ui_locales', 'ar');
  const full = new URL(entry.path + start.search, entry.origin);
  const bare = new URL(entry.path, entry.origin);
  for (const init of [{ method: 'POST' }, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }]) {
    const response = await harness.send(full, init);
    assert.equal(response.status, 415);
    assert.deepEqual([...response.headers], []);
    assert.equal(await response.text(), '');
  }
  const bodyOnly = await harness.send(bare, { method: 'POST', body: start.searchParams });
  const retry = redirectTo(bodyOnly, { status: 302, path: '/authenticationendpoint/retry.do' }, entry.origin);
  assert.equal(retry.searchParams.get('sp'), entryContext.application);
  assert.deepEqual([...retry.searchParams.keys()], ['sp', 'tenantDomain', 'authFlowId']);

  const queryCallback = new URL(bare);
  queryCallback.searchParams.set('redirect_uri', auth.redirectUri);
  const fromForm = redirectTo(await harness.send(queryCallback, { method: 'POST', body: start.searchParams }), waiting, entry.origin);
  assert.deepEqual([...fromForm.searchParams.keys()], [
    'commonAuthCallerPath', 'forceAuth', 'passiveAuth', 'redirect_uri', 'tenantDomain', 'sessionDataKey', 'relyingParty',
    'type', 'sp', 'isSaaSApp', 'trx', 'authenticators',
  ]);
  assert.equal(fromForm.searchParams.get('sp'), entryContext.application);
  assert.equal(fromForm.searchParams.get('relyingParty'), auth.clientId);

  const next = redirectTo(await harness.send(full, {
    method: 'POST', body: new URLSearchParams({ state: 'form-state', ui_locales: 'en', nonce: 'form-nonce' }),
  }), waiting, entry.origin);
  assert.equal(next.searchParams.get('state'), 'query-state');
  assert.equal(next.searchParams.get('ui_locales'), 'ar');
  assert.equal(next.searchParams.has('nonce'), false);

  const passive = redirectTo(await harness.send(full, { method: 'POST', body: new URLSearchParams({ prompt: 'none' }) }), { status: 302 }, appOrigin);
  assert.equal(passive.searchParams.get('error'), 'login_required');
  const repeatedForm = new URLSearchParams(start.search);
  repeatedForm.append('state', 'second');
  const repeated = redirectTo(await harness.send(bare, { method: 'POST', body: repeatedForm }),
    { status: 400, path: '/authenticationendpoint/oauth2_error.do' }, entry.origin);
  assert.equal(repeated.searchParams.get('oauthErrorMsg'), 'Invalid authorization request with repeated parameters');
});

test('an exact form media type forwards POST fields and gives them precedence over the query', async () => {
  const harness = setup();
  const { entry, login } = staging.browserAuthentication;
  const bare = new URL(entry.path, entry.origin);
  const mixed = new URL(bare);
  mixed.search = new URLSearchParams({ redirect_uri: auth.redirectUri, state: 'query-state', scope: 'openid' }).toString();
  const body = harness.client.authorize('form-state').searchParams;
  body.set('nonce', 'form-nonce');
  body.set('ui_locales', 'ar');
  const exact = { 'Content-Type': 'application/x-www-form-urlencoded' };
  for (const target of [bare, mixed]) {
    const response = await harness.send(target, { method: 'POST', headers: exact, body });
    const opening = redirectTo(response, { ...login, queryFields: [...login.queryFields, 'nonce'].sort() }, entry.origin);
    assert.equal(opening.searchParams.get('state'), 'form-state');
    assert.equal(opening.searchParams.get('scope'), body.get('scope'));
    assert.equal(opening.searchParams.get('nonce'), 'form-nonce');
    assert.equal(opening.searchParams.get('ui_locales'), 'ar');
  }
  const duplicates = new URLSearchParams(body);
  duplicates.append('state', 'discarded-state');
  const rejected = await harness.send(bare, { method: 'POST', headers: exact, body: duplicates });
  const callback = redirectTo(rejected, { status: 400 }, appOrigin);
  assert.equal(callback.searchParams.get('state'), 'form-state');
  assert.equal(callback.searchParams.get('error'), 'invalid_request');
  assert.equal(callback.searchParams.get('error_description'), 'Invalid authorization request with repeated parameters');
  assert.equal(await rejected.text(), '');
});

test('opening redirects match the observed ordered query and preserve encoded values', async () => {
  const harness = setup();
  const { entry, login, initialRedirectOrder: order } = staging.browserAuthentication;
  const native = staging.nativeAuthentication;
  const state = 'synthetic & + state';
  const fields = Object.entries({
    client_id: auth.clientId, redirect_uri: auth.redirectUri, response_type: 'code', state,
    scope: 'urn:uae:digitalid:profile:general', acr_values: 'urn:safelayer:tws:policies:authentication:level:low', ui_locales: 'en',
  });
  const extras = Object.entries({ nonce: 'synth+ /==', prompt: 'login', response_mode: 'fragment', test_opaque: 'keep me' });
  const manyExtras = Array.from({ length: 8 }, (_, index) => ['qa_optional_' + index, 'check']);
  for (const [input, gatewayOrder, nextOrder, nextPath] of [
    [fields, order.gateway, order.browser, login.path],
    [[...fields].reverse(), order.gatewayReversed, order.browser, login.path],
    [[...fields, ...extras, ['test_opaque', 'ignored']], order.gatewayExpanded, order.browserExpanded, login.path],
    [[...fields, ...manyExtras], order.gatewayMany, undefined, login.path],
    [fields.map(([name, value]) => [name, name === 'acr_values' ? native.acrValues : value]), order.gateway, order.native, native.waiting.path],
  ] as const) {
    const inputQuery = new URLSearchParams(input.map(([name, value]): [string, string] => [name, value]));
    const start = await harness.send('/idshub/authorize?' + inputQuery.toString().replaceAll('+', '%20'));
    const identity = redirectTo(start, entry, entry.origin);
    assert.deepEqual([...identity.searchParams.keys()], gatewayOrder);
    const response = await harness.send(identity);
    assert.deepEqual([...response.headers.keys()], ['location']);
    const next = redirectTo(response, { status: 302, path: nextPath }, entry.origin);
    if (nextOrder) assert.deepEqual([...next.searchParams.keys()], nextOrder);
    for (const url of [identity, next]) {
      assert.match(url.search, /(?:\?|&)state=synthetic\+%26\+%2B\+state(?:&|$)/);
      for (const name of new Set(inputQuery.keys())) {
        assert.deepEqual(url.searchParams.getAll(name), [inputQuery.get(name)]);
      }
    }
  }
});

test('optional OpenID display, claim locale, and login hint values survive the sandbox redirects', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  const hint = 'synthetic-oidc-user@example.invalid';
  const cases = [
    ...['page', 'popup', 'touch', 'wap', 'synthetic-unknown', ''].map(display => ({ display })),
    { login_hint: hint }, { login_hint: 'synthetic-opaque' }, { login_hint: '' },
    { claims_locales: 'ar en-US' }, { claims_locales: '' },
    { login_hint: hint, display: 'popup', claims_locales: 'ar en-US', ui_locales: 'ar' },
  ];
  for (const fields of cases) {
    const start = harness.client.authorize('optional-openid-parameters');
    start.searchParams.set('scope', 'openid');
    for (const [name, value] of Object.entries(fields)) start.searchParams.set(name, value);
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    const opening = redirectTo(await harness.send(identity), { status: 302, path: login.path }, entry.origin);
    for (const [name, value] of Object.entries(fields)) {
      assert.deepEqual(identity.searchParams.getAll(name), [value]);
      assert.deepEqual(opening.searchParams.getAll(name), [value]);
    }
    const page = await harness.send(opening);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
    assert.equal(page.headers.get('Vary'), 'accept-encoding');
    const html = await page.text();
    assert.match(html, start.searchParams.get('ui_locales') === 'ar' ? /<html lang="ar" dir="rtl">/ : /<html lang="en">/);
    assert.match(html, /<select[^>]*name="username"[^>]*><option value="">/);
    assert.doesNotMatch(html, /<option\b[^>]*\bselected(?:\s|>)/);
  }
});

test('the public sandbox forwards username to identity and omits it from the ordinary sign-in pages', async () => {
  const harness = setup();
  const { entry, initialRedirectOrder, login } = staging.browserAuthentication;
  const { acrValues: nativeAcr, waiting } = staging.nativeAuthentication;
  const username = 'reserved-synthetic-user@example.invalid';
  for (const values of [[username], [''], [username, 'second-synthetic-user@example.invalid']]) {
    const start = harness.client.authorize('username-query');
    for (const value of values) start.searchParams.append('username', value);
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    assert.deepEqual(identity.searchParams.getAll('username'), [values[0]]);
    assert.deepEqual([...identity.searchParams.keys()], [...initialRedirectOrder.gateway, 'username']);
    const opening = redirectTo(await harness.send(identity), { status: 302, path: login.path }, entry.origin);
    assert.deepEqual([...opening.searchParams.keys()], initialRedirectOrder.browser);
    const page = await harness.send(opening);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('Content-Type'), login.contentType);
    const html = await page.text();
    assert.match(html, /<select[^>]*name="username"[^>]*><option value="">/);
    assert.doesNotMatch(html, /<option\b[^>]*\bselected(?:\s|>)/);
  }

  const profileScope = 'urn:uae:digitalid:profile:general';
  for (const [method, acr, scope, path] of [
    ['GET', nativeAcr, profileScope, waiting.path], ['GET', browserAcr, 'openid', login.path],
    ['POST', browserAcr, profileScope, login.path], ['POST', nativeAcr, profileScope, waiting.path],
  ] as const) {
    const identity = new URL(entry.path, entry.origin);
    const fields = harness.client.authorize('identity-username-query').searchParams;
    for (const [key, value] of Object.entries({ username, scope, acr_values: acr })) fields.set(key, value);
    if (method === 'GET') identity.search = fields.toString();
    const response = await harness.send(identity, {
      method,
      ...(method === 'POST' && { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: fields }),
    });
    const opening = redirectTo(response, { status: 302, path }, entry.origin);
    assert.equal(opening.searchParams.has('username'), false);
    assert.equal(opening.searchParams.get('scope'), scope);
    assert.equal(opening.searchParams.get('acr_values'), acr);
    assert.equal(await response.text(), '');
  }
});

test('the gateway rejects a tab in scope while the identity host forwards the original scope', async () => {
  const harness = setup();
  const start = harness.client.authorize('synthetic-scope-spacing');
  const { entry, login } = authorizationContract;
  for (const separator of [' ', '   ', '\t']) {
    const scope = 'openid' + separator + 'urn:uae:digitalid:profile:general';
    start.searchParams.set('scope', scope);
    const gateway = await harness.send(start);
    if (separator === '\t') {
      assert.equal(gateway.status, 403);
      assert.equal(gateway.headers.get('Content-Type'), 'text/html');
      assert.equal(gateway.headers.get('Pragma'), 'no-cache');
      assert.equal(gateway.headers.get('Location'), null);
      assert.match(await gateway.text(), /<title>Access Forbidden<\/title>/);
    } else {
      assert.equal(redirectTo(gateway, entry, entry.origin).searchParams.get('scope'), scope);
    }
    const identity = await harness.send(new URL(entry.path + start.search, entry.origin));
    assert.equal(redirectTo(identity, login, entry.origin).searchParams.get('scope'), scope);
  }
});

test('staging locale selection preserves query values and resolves native return URLs separately', async () => {
  const harness = setup();
  const { entry, login, localeSelection } = authorizationContract;
  const native = staging.nativeAuthentication;
  for (const { locale, browser, display, returnLocale, returnDisplay } of localeSelection.samples) {
    const headers = { 'Accept-Language': browser === 'ar' ? localeSelection.arabicHeader : localeSelection.englishHeader };
    const authorization = harness.client.authorize('locale-state');
    if (locale === null) authorization.searchParams.delete('ui_locales');
    else authorization.searchParams.set('ui_locales', locale);
    for (const [useNative, path] of [[false, login.path], [true, native.waiting.path]] as const) {
      if (useNative) authorization.searchParams.set('acr_values', native.acrValues);
      const identity = redirectTo(await harness.send(authorization, { headers }), entry, entry.origin);
      const next = redirectTo(await harness.send(identity, { headers }), { status: 302, path }, entry.origin);
      assert.deepEqual(next.searchParams.getAll('ui_locales'), locale === null ? [] : [locale]);
      const response = await harness.send(next, { headers });
      assert.equal(response.status, 200);
      for (const [name, value] of Object.entries(localeSelection.pageHeaders)) {
        assert.equal(response.headers.get(name), value, name);
      }
      const html = await response.text();
      assert.match(html, display === 'ar' ? /<html lang="ar" dir="rtl">/ : /<html lang="en">/);
      if (!useNative) continue;
      const appLink = html.match(/href="(uaepass:[^"]+)"/)?.[1];
      assert.ok(appLink);
      const handoff = new URL(appLink.replaceAll('&amp;', '&'));
      for (const field of ['successurl', 'failureurl']) {
        const callback = new URL(handoff.searchParams.get(field)!);
        assert.deepEqual([...callback.searchParams.keys()], native.resumeQueryFields);
        assert.equal(callback.searchParams.get('ui_locales'), returnLocale);
      }
      const request = next.searchParams.get('sessionDataKey');
      assert.ok(request);
      const decision = new URL('/_simulator/native-approval', next);
      const returned = redirectTo(await harness.send(decision, {
        method: 'POST', body: new URLSearchParams({ request, persona: 'sop3', decision: 'decline' }),
      }), { status: 303, path }, entry.origin);
      assert.equal(returned.href, new URL(handoff.searchParams.get('failureurl')!).href);
      const resume = await harness.send(returned, { headers });
      assert.equal(resume.status, 200, JSON.stringify(locale));
      assert.match(await resume.text(), returnDisplay === 'ar' ? /<html lang="ar" dir="rtl">/ : /<html lang="en">/);
      if (locale === '') {
        const duplicate = new URL(returned);
        duplicate.searchParams.append('ui_locales', '');
        assert.equal((await harness.send(duplicate)).status, 400);
        const omitted = new URL(returned);
        omitted.searchParams.delete('ui_locales');
        assert.equal((await harness.send(omitted)).status, 400);
      }
    }
  }
});

test('the gateway denies tabbed locales and direct identity authorization renders them as trimmed', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  const start = harness.client.authorize('locale-tab');
  start.searchParams.set('ui_locales', '\tar\t');
  const gateway = await harness.send(start);
  assert.equal(gateway.status, 403);
  assert.equal(gateway.headers.get('Pragma'), 'no-cache');
  assert.equal(gateway.headers.get('Location'), null);
  assert.match(await gateway.text(), /<title>Access Forbidden<\/title>/);

  const direct = new URL(entry.path + start.search, entry.origin);
  const opening = redirectTo(await harness.send(direct), { status: 302, path: login.path }, entry.origin);
  assert.equal(opening.searchParams.get('ui_locales'), '\tar\t');
  assert.match(await (await harness.send(opening)).text(), /<html lang="ar" dir="rtl">/);
});

test('prompt=login requests fresh browser authentication when a provider session exists', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const { entry, login } = authorizationContract;
  const start = harness.client.authorize('force-auth-state');
  start.searchParams.set('prompt', 'login');
  const identity = redirectTo(await harness.send(start), entry, entry.origin);
  const next = redirectTo(await harness.send(identity, { headers: { Cookie: cookie } }),
    { status: 302, path: login.path }, entry.origin);
  assert.equal(next.searchParams.get('forceAuth'), 'true');
  assert.equal(next.searchParams.get('prompt'), 'login');
  assert.equal(next.searchParams.get('state'), 'force-auth-state');
  const response = await harness.send(next);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Login to UAE PASS/);
});

test('the login redirect preserves optional query fields and the staging prompt flags', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  const cases = [
    [undefined, undefined, undefined, undefined, false],
    ['', '', '', '', false],
    ['consent', 'query', 'urn:synthetic:unknown', 'Synthet1c/+==', false],
    ['select_account', 'fragment', ' urn:synthetic:unknown  urn:uae:digitalid:profile:general ', 'synthetic & state', false],
    [' login  consent ', 'form_post', undefined, 'synthetic-state', true],
    ['login select_account', 'synthetic-unknown', undefined, 'synthetic-state', false],
    ['login login', undefined, undefined, 'synthetic-state', false],
    [' none ', undefined, undefined, 'synthetic-state', false],
  ] as const;
  for (const [prompt, responseMode, scope, state, forceAuth] of cases) {
    const start = harness.client.authorize('fixture-state');
    const fields = { prompt, response_mode: responseMode, scope, state };
    for (const [name, value] of Object.entries(fields)) {
      if (value === undefined) start.searchParams.delete(name);
      else start.searchParams.set(name, value);
    }
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    const next = redirectTo(await harness.send(identity), { status: 302, path: login.path }, entry.origin);
    for (const [name, value] of Object.entries(fields)) {
      assert.deepEqual(identity.searchParams.getAll(name), value === undefined ? [] : [value], name);
      assert.deepEqual(next.searchParams.getAll(name), value === undefined ? [] : [value], name);
    }
    assert.equal(next.searchParams.get('forceAuth'), String(forceAuth));
    assert.equal(next.searchParams.get('passiveAuth'), 'false');
  }
});

test('form_post delivers terminal authorization errors as an auto-submitting callback form', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const cases = [
    ['prompt', 'none', 'login_required', 'Authentication required'],
    ['response_type', 'invalid-fixture', 'invalid_request', 'Invalid response_type parameter value'],
  ] as const;
  for (const [name, value, error, description] of cases) {
    const start = harness.client.authorize('Synthet1c/+== & next');
    start.searchParams.set(name, value);
    start.searchParams.set('response_mode', 'form_post');
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    const response = await harness.send(identity);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/html');
    assert.equal(response.headers.get('cache-control'), null);
    assert.equal(response.headers.get('location'), null);
    const html = await response.text();
    assert.ok(html.includes(`method="post" action="${auth.redirectUri}"`));
    assert.match(html, /\.submit\(\)/);
    const inputs = [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
      .map(([, field, input]) => [field, input]);
    assert.deepEqual(inputs, [['error', error], ['error_description', description], ['state', 'Synthet1c/+== &amp; next']]);
  }
});

test('passive authorization errors preserve opaque state in every observed response carrier', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const description = 'Authentication required';
  const error = 'login_required';
  const attributeEntities = { '&amp;': '&', '&quot;': '"', '&#39;': "'" };

  for (const { value, encoded } of staging.identityAuthorizationState) {
    const start = harness.client.authorize(value);
    start.searchParams.set('scope', 'openid urn:uae:digitalid:profile:general');
    start.searchParams.set('prompt', 'none');
    start.searchParams.set('nonce', 'synthetic-test-nonce');
    const identity = new URL(entry.path + start.search, entry.origin);

    for (const [type, mode, carrier] of [
      ['code', 'query', 'query'], ['code id_token', 'fragment', 'fragment'], ['code', 'form_post', 'form'],
    ] as const) {
      identity.searchParams.set('response_type', type);
      identity.searchParams.set('response_mode', mode);
      const response = await harness.send(identity);
      assert.equal(response.headers.get('Cache-Control'), null);
      assertPassiveRequestCookies(response);
      if (carrier === 'form') {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Content-Type'), 'text/html');
        assert.equal(response.headers.get('Vary'), 'accept-encoding');
        assert.equal(response.headers.get('Location'), null);
        const markup = await response.text();
        assert.ok(markup.includes(`method="post" action="${auth.redirectUri}"`));
        const fields = [...markup.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
          .map(([, name, raw]) => [name, raw!.replace(/&(?:amp|quot|#39);/g, entity =>
            attributeEntities[entity as keyof typeof attributeEntities])]);
        assert.deepEqual(fields, [['error', error], ['error_description', description], ['state', value]]);
        continue;
      }

      const callback = redirectTo(response, { status: 302 }, appOrigin);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(response.headers.get('Content-Type'), null);
      assert.equal(await response.text(), '');
      const parameters = carrier === 'fragment' ? callback.hash : callback.search;
      assert.equal(carrier === 'fragment' ? callback.search : callback.hash, '');
      assert.equal(parameters.match(/(?:^|[?#&])state=([^&]*)/)?.[1], encoded);
      assert.deepEqual([...new URLSearchParams(parameters.slice(1))], [['error_description', description], ['state', value], ['error', error]]);
    }
  }
});

test('the OAuth error page selects the first query or form fields and renders English details', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const page = authorizationErrors.page;
  const first = { oauthErrorCode: 'invalid_request', oauthErrorMsg: 'invalid.redirect.uri' };
  const second = { oauthErrorCode: 'invalid_client', oauthErrorMsg: 'application.not.found' };
  const formType = 'application/x-www-form-urlencoded';
  for (const [query, body, type, description] of [
    [new URLSearchParams(), null, undefined, undefined],
    [new URLSearchParams({ oauthErrorMsg: first.oauthErrorMsg }), null, undefined, undefined],
    [new URLSearchParams({ oauthErrorCode: first.oauthErrorCode }), null, undefined, undefined],
    [new URLSearchParams({ ...first, oauthErrorCode: '', crId: 'unissued-fixture' }), null, undefined, first.oauthErrorMsg],
    [new URLSearchParams({ ...first, oauthErrorMsg: second.oauthErrorMsg }), null, undefined, second.oauthErrorMsg],
    [new URLSearchParams([...Object.entries(first), ['oauthErrorMsg', second.oauthErrorMsg]]), null, undefined, first.oauthErrorMsg],
    [new URLSearchParams(first), new URLSearchParams(second), formType, first.oauthErrorMsg],
    [new URLSearchParams({ oauthErrorCode: first.oauthErrorCode }), new URLSearchParams({ oauthErrorMsg: first.oauthErrorMsg }), formType, first.oauthErrorMsg],
    [new URLSearchParams(), new URLSearchParams(first), formType + '; charset=UTF-8', first.oauthErrorMsg],
    [new URLSearchParams(), new URLSearchParams(first), formType.toUpperCase(), first.oauthErrorMsg],
    [new URLSearchParams(), JSON.stringify(first), 'application/json', undefined],
    [new URLSearchParams({ ...first, oauthErrorMsg: 'Check support & retry', ui_locales: 'ar' }), null, undefined, 'Check support &amp; retry'],
  ] as const) {
    const url = new URL('/authenticationendpoint/oauth2_error.do', entry.origin);
    url.search = query.toString();
    const response = await harness.send(url, {
      method: body === null ? 'GET' : 'POST', body,
      headers: { 'Accept-Language': 'ar-AE,ar;q=0.9,en;q=0.4', ...(type && { 'Content-Type': type }) },
    });
    assert.equal(response.status, page.status);
    for (const [name, value] of Object.entries({ ...page.headers, pragma: null, vary: null })) {
      assert.equal(response.headers.get(name), value);
    }
    const markup = await response.text();
    assert.match(markup, /<html lang="en">/);
    assert.match(markup, /<title>UAE PASS<\/title>/);
    assert.ok(markup.includes(page.heading));
    assert.equal(markup.includes(page.detailsLabel), description !== undefined);
    if (description !== undefined) assert.ok(markup.includes(`<p>${description}</p>`));
  }
});

test('authorization without a supported ACR stays on the provider retry page', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  for (const acr of [undefined, '', 'urn:fixture:unsupported-acr']) {
    const start = harness.client.authorize('unsupported-acr');
    if (acr === undefined) start.searchParams.delete('acr_values');
    else start.searchParams.set('acr_values', acr);
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    const retry = redirectTo(await harness.send(identity), authorizationErrors.unsupportedAcr, entry.origin);
    const request = retry.searchParams.get('authFlowId');
    assert.ok(request);
    assert.match(request, uuid);
    assert.equal(retry.searchParams.get('sp'), staging.browserAuthentication.entryContext.application);
    assert.equal(retry.searchParams.get('tenantDomain'), 'carbon.super');
    await assertProviderAuthorizationError(harness, retry);
    const resume = new URL(entry.path, entry.origin);
    resume.searchParams.set('sessionDataKey', request);
    const invalidContext = redirectTo(await harness.send(resume), authorizationErrors.oauthError, entry.origin);
    assert.equal(invalidContext.searchParams.get('oauthErrorMsg'), 'Invalid authorization request');
  }
});

test('unissued and unfinished authorization resumes return the staging errors before a decision', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const wire = staging.identityAuthorizationResumeErrors;
  const unissued = 'synthetic-unissued-resume';
  const { login, request: unfinished } = await openLogin(harness, harness.client.authorize('before-selection'));
  for (const [method, context, client] of [
    ['GET', unissued, undefined], ['GET', '', undefined], ['GET', unissued, auth.clientId],
    ['GET', unissued, 'unregistered'], ['GET', unissued, ''], ['GET', '', auth.clientId],
    ['HEAD', unissued, auth.clientId], ['POST', unissued, auth.clientId],
    ['GET', unfinished, undefined], ['GET', unfinished, auth.clientId], ['HEAD', unfinished, undefined], ['POST', unfinished, undefined],
  ] as const) {
    const target = new URL(entry.path, entry.origin);
    const fields = new URLSearchParams({ sessionDataKey: context, ...(client !== undefined && { client_id: client }) });
    if (method !== 'POST') target.search = fields.toString();
    const response = await harness.send(target, { method, ...(method === 'POST' && { body: fields }) });
    const error = redirectTo(response, authorizationErrors.oauthError, entry.origin);
    const expected = client === undefined ? wire.clientOmitted : wire.clientProvided;
    assert.deepEqual([...error.searchParams.keys()], wire.queryOrder);
    assert.equal(error.searchParams.get('oauthErrorCode'), expected.code);
    assert.equal(error.searchParams.get('oauthErrorMsg'), expected.description);
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
  }
  const initialPage = await harness.send(login);
  assert.equal(initialPage.status, 200);
  assert.match(await initialPage.text(), /<form method="post" action="\/commonauth"/);
});

test('the retry endpoint shows the staging error page for missing, unrecognized and active flow IDs', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const retry = new URL(authorizationErrors.unsupportedAcr.path, entry.origin);
  await assertProviderAuthorizationError(harness, retry);
  retry.searchParams.set('authFlowId', 'synthetic-unrecognized-flow');
  await assertProviderAuthorizationError(harness, retry);

  const { request, pageCookie } = await openLogin(harness, harness.client.authorize('active-flow-state'));
  retry.searchParams.set('authFlowId', request);
  await assertProviderAuthorizationError(harness, retry);
  const withCookie = await harness.send(retry, { headers: { Cookie: pageCookie } });
  assert.equal(withCookie.status, 200);
  assert.deepEqual(withCookie.headers.getSetCookie(), []);
});

test('authorization selects the browser or native flow from the supported ACRs and allows an omitted scope', async () => {
  const harness = setup();
  const contract = authorizationContract;
  const native = staging.nativeAuthentication;
  for (const [second, waitingPath] of [
    ['urn:fixture:unknown-acr', contract.login.path], [native.acrValues, native.waiting.path],
  ]) {
    const start = harness.client.authorize('multiple-acrs');
    start.searchParams.delete('scope');
    start.searchParams.set('acr_values', `${start.searchParams.get('acr_values')} ${second}`);
    const identity = redirectTo(await harness.send(start), contract.entry, contract.entry.origin);
    const waiting = redirectTo(await harness.send(identity), { status: 302, ...(waitingPath && { path: waitingPath }) }, contract.entry.origin);
    assert.equal(waiting.searchParams.get('acr_values'), start.searchParams.get('acr_values'));
    assert.equal(waiting.searchParams.get('state'), 'multiple-acrs');
    assert.equal(waiting.searchParams.has('scope'), false);
    assert.equal(waiting.searchParams.has('trx'), waitingPath === native.waiting.path);
    assert.equal((await harness.send(waiting)).status, 200);
  }
});

test('staging treats only ordinary spaces as authentication level separators', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  const native = staging.nativeAuthentication;
  const web = browserAcr;
  const mobile = native.acrValues;
  const waiting = native.waiting.path;
  const retry = authorizationErrors.unsupportedAcr.path;
  const samples = [
    [' ' + web + ' ', login.path], [' ' + mobile + ' ', waiting], [mobile + '   ', waiting],
    [web + '  ' + mobile, waiting], [mobile + ' ' + web, waiting],
    ['unknown ' + web, login.path], ['unknown ' + mobile, waiting],
    [web + ',' + mobile, retry], [web + '+' + mobile, retry],
    ['\u00a0' + mobile, retry], [web + '\u00a0' + mobile, retry], [web + ' \u00a0' + mobile, login.path],
    ['\t' + mobile, retry, true], [mobile + '\t', retry, true], [web + '\t' + mobile, retry, true],
    [web + '\n' + mobile, retry, true], [web + '\r' + mobile, retry, true],
    [web + ' \t ' + mobile, waiting, true], [web + ' \t' + mobile, login.path, true], [web + '\t ' + mobile, waiting, true],
    [web + '-synthetic', retry], [mobile + '-synthetic', retry], ['synthetic-' + mobile, retry],
    [web.toUpperCase(), retry], [mobile.toUpperCase(), retry], [web.replace(':low', ':high'), retry],
  ] as const;

  for (const [acr, path, deniedByGateway] of samples) {
    const start = harness.client.authorize('acr-spacing');
    start.searchParams.set('acr_values', acr);
    const gateway = await harness.send(start);
    if (deniedByGateway) {
      assert.equal(gateway.status, 403);
      assert.equal(gateway.headers.get('Content-Type'), 'text/html');
      assert.equal(gateway.headers.get('Pragma'), 'no-cache');
      assert.equal(gateway.headers.get('Location'), null);
    } else {
      assert.equal(redirectTo(gateway, entry, entry.origin).searchParams.get('acr_values'), acr);
    }

    const direct = new URL(entry.path + start.search, entry.origin);
    const result = redirectTo(await harness.send(direct), { status: 302, path }, entry.origin);
    if (path === retry) {
      assert.deepEqual([...result.searchParams.keys()], ['sp', 'tenantDomain', 'authFlowId']);
      assert.equal(result.searchParams.get('acr_values'), null);
    } else {
      assert.equal(result.searchParams.get('acr_values'), acr);
      assert.equal(result.searchParams.has('trx'), path === waiting);
    }
  }
});

test('only a selected, unexpired authorization can be approved', async () => {
  const harness = setup();
  const { request, html } = await openLogin(harness, harness.client.authorize('test-state'));
  const beforeSelection = { cancelOnWeb: '', password: '', sessionDataKey: request, tocommonauth: 'true', username: '' };
  assert.equal((await submitAuthentication(harness, beforeSelection)).status, 400);
  const select = (persona: string) => submitAuthentication(harness, browserSignInFields(html, persona));
  const selected = await select('sop3');
  assert.equal(selected.status, 302);
  assert.equal((await select('sop1')).status, 400);
  const waiting = new URL(selected.headers.get('location')!);
  const response = await harness.send(waiting);
  const routes = readBrowserWaiting(await response.text(), waiting);
  const phone = () => signingBrowser(harness)(routes.phone, { ...routes.resumeFields, decision: 'approve' });

  harness.advance(10 * 60 * 1000);
  const expired = await phone();
  assert.equal(expired.status, 400);
  assert.equal(expired.headers.get('location'), null);
  assert.equal(expired.headers.get('set-cookie'), null);
});
