import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { identityProviderOrigin, providerOrigin } from '../../src/index.js';
import { oauthConsentLifetimeMs, openIdConsentLifetimeMs } from '../../src/protocol/auth.js';
import { basicCredentials } from '../../src/shared/http.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../support/browser-auth.js';
import { assertResponse, auth, authorize, setup, signingBrowser, submitAuthentication, uuid, type TokenResponse } from '../support/contract.js';
import { staging } from '../support/fixtures.js';
import { generalProfileScope as scope, location, sessionStatePattern, sessionStateSalt, browserStateFrom } from '../support/openid.js';

test('consent approval requires fresh sign-in once the browser session has been idle for 15 minutes', async () => {
  for (const mode of ['query', 'fragment', 'form_post']) {
    const harness = setup();
    const { cookie } = await authorize(harness, 'sop3', [scope]);
    const headers = { Cookie: cookie };
    const formPath = identityProviderOrigin + staging.browserAuthentication.openIdConsent.formPath;

    async function openConsent(state: string) {
      const request = harness.client.authorize(state);
      request.searchParams.set('scope', scope);
      request.searchParams.set('prompt', 'consent');
      request.searchParams.set('response_mode', mode);
      const identity = location(await harness.send(request));
      const page = location(await harness.send(identity, { headers }));
      const id = page.searchParams.get('sessionDataKeyConsent');
      assert.ok(id);
      return id;
    }

    function submit(id: string, decision: 'approve' | 'approveAlways' | 'deny') {
      return harness.send(formPath, { method: 'POST', headers, body: new URLSearchParams({
        sessionDataKeyConsent: id, consent: decision, ...(decision === 'approveAlways' && { rememberApproval: 'on' }),
      }) });
    }

    async function callbackFields(response: Response) {
      if (mode === 'form_post') {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Content-Type'), 'text/html');
        const html = await response.text();
        assert.ok(html.includes(`method="post" action="${auth.redirectUri}"`));
        return new URLSearchParams([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
          .map(([, name, value]): [string, string] => [name!, value!]));
      }
      const callback = location(response);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      return mode === 'fragment' ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
    }

    const active = await openConsent('active-consent');
    const expired = await openConsent('idle-consent');
    const remembered = await openConsent('idle-remembered-consent');
    harness.advance(15 * 60 * 1000 - 1);
    const before = await callbackFields(await submit(active, 'approve'));
    assert.equal(before.get('state'), 'active-consent');
    assert.ok(before.get('code'));

    harness.advance(1);
    for (const [id, state, decision] of [
      [expired, 'idle-consent', 'approve'], [remembered, 'idle-remembered-consent', 'approveAlways'],
    ] as const) {
      const after = await callbackFields(await submit(id, decision));
      assert.deepEqual([...after], [
        ['error', 'login_required'], ['error_description', 'Authentication required'], ['state', state],
      ]);
      const retried = location(await submit(id, 'deny'));
      assert.equal(retried.pathname, '/authenticationendpoint/oauth2_error.do');
      assert.equal(retried.searchParams.get('oauthErrorCode'), 'invalid_request');
    }
  }
});

test('OpenID consent runs after SSO or fresh phone approval and resumes the stored authorization once', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication.openIdConsent;
  const initial = await authorize(harness, 'sop3', ['openid', scope]);
  let cookie = initial.cookie;
  for (const [decision, requestedScope, selected, fresh] of [
    ['deny', 'openid ' + scope, false, false],
    ['approve', 'openid ' + scope, true, false],
    ['approveAlways', 'openid ' + scope, false, false],
    ['approve', 'openid ' + scope, false, true],
    ['approve', 'openid', false, false],
  ] as const) {
    const gateway = harness.client.authorize('local-consent-state');
    gateway.searchParams.set('scope', requestedScope);
    gateway.searchParams.set('prompt', fresh ? 'login consent' : 'consent');
    gateway.searchParams.set('nonce', 'synthetic-consent-nonce');
    const entry = location(await harness.send(gateway));
    let response = await harness.send(entry, { headers: { Cookie: cookie } });
    if (fresh) {
      const login = location(response);
      const picker = await harness.send(login);
      const waiting = location(await submitAuthentication(harness, browserSignInFields(await picker.text(), 'sop3')));
      const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
      const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
      response = await harness.send(location(approved));
      assert.equal(response.headers.getSetCookie().some(value => value.startsWith('opbs=')), false);
      cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? '';
      assert.ok(cookie);
    }
    const consent = location(response);
    assert.equal(consent.origin, identityProviderOrigin);
    assert.equal(consent.pathname, contract.path);
    assert.deepEqual([...consent.searchParams.keys()], contract.queryFields);
    assert.equal(consent.searchParams.get('scope'), contract.scope);
    assert.equal(consent.searchParams.get('application'), 'UAE PASS Staging Sandbox');
    assert.equal(consent.searchParams.get('requestedClaims'), contract.requestedClaims);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(consent.searchParams.get('spQueryParams') ?? '')),
      Object.fromEntries(entry.searchParams));
    assert.match(consent.searchParams.get('session_state') ?? '', sessionStatePattern);
    const id = consent.searchParams.get('sessionDataKeyConsent');
    assert.ok(id);
    assert.match(id, uuid);
    const page = await harness.send(consent, { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    for (const [name, value] of Object.entries(contract.headers)) assert.equal(page.headers.get(name), value);
    const markup = await page.text();
    assert.match(markup, /<form id="consent-form" method="post" action="\/oauth2\/authorize">/);
    assert.match(markup, /name="user_claims_consent" value="true"/);
    for (const claim of contract.requestedClaims.split(',')) {
      assert.ok(markup.includes(`name="consent_${claim.split('_')[0]}"`));
    }
    const form = new URLSearchParams({ user_claims_consent: 'true',
      ...(selected && { consent_0: 'on' }),
      ...(decision === 'approveAlways' && { rememberApproval: 'on' }), sessionDataKeyConsent: id, consent: decision,
    });
    assert.deepEqual([...form.keys()].filter(key => key !== 'consent_0'),
      decision === 'approveAlways' ? contract.rememberedFormFields : contract.formFields);
    const submit = new URL(contract.formPath, identityProviderOrigin);
    const request = { method: 'POST', body: form };
    const unauthenticated = location(await harness.send(submit, request));
    assert.equal(unauthenticated.pathname, '/authenticationendpoint/oauth2_error.do');
    assert.equal(unauthenticated.searchParams.get('oauthErrorMsg'), 'Invalid authorization request');
    const submitted = { ...request, headers: { Cookie: cookie } };
    const submittedResponse = await harness.send(submit, submitted);
    const callback = location(submittedResponse);
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.equal(callback.searchParams.get('state'), 'local-consent-state');
    if (decision === 'deny') {
      assert.deepEqual(Object.fromEntries(callback.searchParams), { ...contract.denied, state: 'local-consent-state' });
    } else {
      assert.deepEqual([...callback.searchParams.keys()], ['code', 'session_state', 'state']);
      assert.notEqual(callback.searchParams.get('session_state'), consent.searchParams.get('session_state'));
      if (fresh) sessionStateSalt(callback.searchParams.get('session_state'), browserStateFrom(submittedResponse));
      const code = callback.searchParams.get('code');
      assert.ok(code);
      const result = await harness.send(providerOrigin + '/idshub/token', {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
      });
      assert.equal(result.status, 200);
      const token = await result.json() as { access_token: string; id_token: string; scope: string };
      assert.equal(token.scope, requestedScope);
      const idClaims = JSON.parse(Buffer.from(token.id_token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
      const info = await harness.send(providerOrigin + '/idshub/userinfo', {
        headers: { Authorization: 'Bearer ' + token.access_token },
      });
      const profile: Record<string, unknown> = await assertResponse(info, staging.residentSop3UserInfo);
      for (const [name, value] of Object.entries(profile)) assert.equal(idClaims[name], value);
    }
    const repeated = location(await harness.send(submit, submitted));
    assert.equal(repeated.pathname, '/authenticationendpoint/oauth2_error.do');
    assert.equal(repeated.searchParams.get('oauthErrorCode'), 'invalid_request');
  }
});

test('consent requests sharing a browser session keep independent contexts and callbacks', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const headers = { Cookie: cookie };
  const { oauthConsent, openIdConsent } = staging.browserAuthentication;
  async function openConsent(openId: boolean, state: string, decision: string) {
    const start = new URL('/oauth2/authorize', identityProviderOrigin);
    start.search = harness.client.authorize(state).search;
    start.searchParams.set('scope', openId ? 'openid ' + scope : scope);
    start.searchParams.set('prompt', 'consent');
    const page = location(await harness.send(start, { headers }));
    assert.equal(page.pathname, openId ? openIdConsent.path : oauthConsent.path);
    assert.equal((await harness.send(page, { headers })).status, 200);
    const id = page.searchParams.get('sessionDataKeyConsent');
    assert.ok(id);
    return { id, openId, state, decision };
  }

  for (const [olderOpenId, olderDecision, newerDecision, newerFirst] of [
    [true, 'approve', 'deny', false], [true, 'deny', 'approveAlways', true], [false, 'approve', 'approve', true],
  ] as const) {
    const older = await openConsent(olderOpenId, 'older-tab-state', olderDecision);
    const newer = await openConsent(true, 'newer-tab-state', newerDecision);
    assert.notEqual(newer.id, older.id);
    for (const { id, openId, decision, state } of newerFirst ? [newer, older] : [older, newer]) {
      const response = await harness.send(identityProviderOrigin + openIdConsent.formPath, {
        method: 'POST', headers, body: new URLSearchParams({
          sessionDataKeyConsent: id, consent: decision, ...(openId && { user_claims_consent: 'true' }),
          ...(decision === 'approveAlways' && { rememberApproval: 'on' }),
        }),
      });
      assert.equal(response.status, 302);
      const callback = location(response);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(callback.searchParams.get('state'), state);
      if (decision === 'deny') {
        assert.deepEqual([...callback.searchParams.keys()], ['error', 'error_description', 'state']);
        assert.deepEqual(Object.fromEntries(callback.searchParams), { ...openIdConsent.denied, state });
        continue;
      }
      assert.deepEqual([...callback.searchParams.keys()], openId ? ['code', 'session_state', 'state'] : ['code', 'state']);
      const code = callback.searchParams.get('code');
      assert.ok(code);
      const exchanged = await harness.send(providerOrigin + '/idshub/token', {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
      });
      assert.equal(exchanged.status, 200);
      const token = await exchanged.json() as TokenResponse & { id_token?: string };
      assert.equal(typeof token.access_token, 'string');
      assert.equal(typeof token.id_token === 'string', openId);
    }
  }
});

test('a missing consent decision returns a query error and consumes the consent context', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const headers = { Cookie: cookie };
  const { openIdConsent } = staging.browserAuthentication;
  const endpoint = identityProviderOrigin + openIdConsent.formPath;
  for (const openId of [false, true]) {
    for (const mode of ['query', 'fragment', 'form_post']) {
      const state = `omitted-consent-${openId}-${mode}`;
      const start = new URL('/oauth2/authorize', identityProviderOrigin);
      start.search = harness.client.authorize(state).search;
      start.searchParams.set('scope', openId ? 'openid ' + scope : scope);
      start.searchParams.set('prompt', 'consent');
      start.searchParams.set('response_mode', mode);
      const consent = location(await harness.send(start, { headers }));
      const id = consent.searchParams.get('sessionDataKeyConsent');
      assert.ok(id);
      const form = new URLSearchParams({ sessionDataKeyConsent: id, ...(openId && { user_claims_consent: 'true' }) });
      const blank = new URLSearchParams(form);
      blank.set('consent', '');
      const invalid = await harness.send(endpoint, { method: 'POST', headers, body: blank });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.headers.get('Location'), null);

      const response = await harness.send(endpoint, { method: 'POST', headers, body: form });
      assert.equal(response.status, 302);
      assert.deepEqual([...response.headers.keys()], ['location']);
      assert.equal(await response.text(), '');
      const callback = location(response);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(callback.hash, '');
      assert.deepEqual([...callback.searchParams], [
        ['error', 'invalid_request'], ['error_description', 'Empty consent provided'], ['state', state],
      ]);

      form.set('consent', 'deny');
      const retried = await harness.send(endpoint, { method: 'POST', headers, body: form });
      assert.equal(retried.status, 302);
      const error = location(retried);
      assert.equal(error.origin + error.pathname, identityProviderOrigin + '/authenticationendpoint/oauth2_error.do');
      assert.equal(error.searchParams.get('oauthErrorCode'), 'invalid_request');
      assert.equal(error.searchParams.get('oauthErrorMsg'), 'Invalid authorization request');
    }
  }
});

test('OpenID consent denial omits absent and empty state in every observed response mode', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication.openIdConsent;
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const headers = { Cookie: cookie };
  for (const mode of ['query', 'fragment', 'form_post']) {
    for (const state of [undefined, '']) {
      const gateway = harness.client.authorize('auth-state');
      if (state === undefined) gateway.searchParams.delete('state');
      else gateway.searchParams.set('state', state);
      gateway.searchParams.set('scope', 'openid ' + scope);
      gateway.searchParams.set('prompt', 'consent');
      gateway.searchParams.set('response_mode', mode);
      const entry = location(await harness.send(gateway));
      const consent = location(await harness.send(entry, { headers }));
      assert.equal(consent.pathname, contract.path);
      const context = consent.searchParams.get('sessionDataKeyConsent');
      assert.ok(context);
      assert.equal((await harness.send(consent, { headers })).status, 200);
      const form = new URLSearchParams({ user_claims_consent: 'true', sessionDataKeyConsent: context, consent: 'deny' });
      const result = await harness.send(entry.origin + contract.formPath, { method: 'POST', headers, body: form });
      assert.equal(result.headers.get('Cache-Control'), null);
      assert.equal(result.headers.get('Set-Cookie'), null);
      let fields: URLSearchParams;
      if (mode === 'form_post') {
        assert.equal(result.status, 200);
        assert.equal(result.headers.get('Content-Type'), 'text/html');
        assert.equal(result.headers.get('Vary'), 'accept-encoding');
        assert.equal(result.headers.get('Location'), null);
        const markup = await result.text();
        assert.ok(markup.includes(`method="post" action="${auth.redirectUri}"`));
        fields = new URLSearchParams([...markup.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
          .map(([, name, value]): [string, string] => [name!, value!]));
        assert.deepEqual([...fields.keys()], ['error', 'error_description', 'session_state']);
        assert.match(fields.get('session_state') ?? '', sessionStatePattern);
        fields.delete('session_state');
      } else {
        const callback = location(result);
        assert.equal(callback.origin + callback.pathname, auth.redirectUri);
        fields = mode === 'fragment' ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
        assert.deepEqual([...fields.keys()], ['error', 'error_description']);
      }
      assert.deepEqual(Object.fromEntries(fields), contract.denied);
    }
  }
});

for (const [name, consentContract, lifetimeMs] of [
  ['OpenID', staging.browserAuthentication.openIdConsent, openIdConsentLifetimeMs],
  ['OAuth-only', staging.browserAuthentication.oauthConsent, oauthConsentLifetimeMs],
] as const) {
  test(`${name} consent rejects decisions after the authorization context expires`, async () => {
    const { formPath, denied } = staging.browserAuthentication.openIdConsent;
    const state = 'consent-age';
    const openId = name === 'OpenID';
    const scopes = openId ? ['openid', scope] : [scope];
    const wire = staging.identityAuthorizationResumeErrors;
    for (const [expired, decision] of [[false, 'deny'], [true, 'deny'], [true, 'approve']] as const) {
      const harness = setup();
      const { cookie } = await authorize(harness, 'sop3', scopes);
      const headers = { Cookie: cookie };
      const start = harness.client.authorize(state);
      start.searchParams.set('scope', scopes.join(' '));
      start.searchParams.set('prompt', 'consent');
      const entry = location(await harness.send(start));
      const consent = location(await harness.send(entry, { headers }));
      assert.equal(consent.pathname, consentContract.path);
      const id = consent.searchParams.get('sessionDataKeyConsent');
      assert.ok(id);
      if (expired) harness.advance(lifetimeMs + 1);
      const view = await harness.send(consent, { headers });
      assert.equal(view.status, 200);
      assert.ok((await view.text()).includes(`name="sessionDataKeyConsent" value="${id}"`));
      const response = await harness.send(entry.origin + formPath, {
        method: 'POST', headers,
        body: new URLSearchParams({ ...(openId && { user_claims_consent: 'true' }), sessionDataKeyConsent: id, consent: decision }),
      });
      assert.equal(response.status, 302);
      for (const header of ['Content-Type', 'Cache-Control', 'Vary', 'Set-Cookie']) assert.equal(response.headers.get(header), null);
      assert.equal(await response.text(), '');
      const callback = location(response);
      if (expired) {
        assert.equal(callback.origin, identityProviderOrigin);
        assert.equal(callback.pathname, '/authenticationendpoint/oauth2_error.do');
        assert.deepEqual([...callback.searchParams.keys()], wire.queryOrder);
        assert.equal(callback.searchParams.get('oauthErrorCode'), wire.clientOmitted.code);
        assert.equal(callback.searchParams.get('oauthErrorMsg'), wire.clientOmitted.description);
        assert.match(callback.searchParams.get('crId') ?? '', uuid);
        continue;
      }
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.deepEqual([...callback.searchParams.keys()], ['error', 'error_description', 'state']);
      assert.deepEqual(Object.fromEntries(callback.searchParams), { ...denied, state });
    }
  });
}

test('revisiting OAuth and OpenID consent preserves the form while a repeated decision is rejected', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  const { openIdConsent, oauthConsent } = staging.browserAuthentication;
  const wire = staging.identityAuthorizationResumeErrors;
  for (const openId of [false, true]) {
    for (const decision of ['approve', 'deny']) {
      const state = `synthetic-consent-${openId}-${decision}`;
      const start = harness.client.authorize(state);
      start.searchParams.set('scope', openId ? 'openid ' + scope : scope);
      start.searchParams.set('prompt', 'consent');
      const entry = location(await harness.send(start));
      const consent = location(await harness.send(entry, { headers: { Cookie: cookie } }));
      assert.equal(consent.pathname, openId ? openIdConsent.path : oauthConsent.path);
      const id = consent.searchParams.get('sessionDataKeyConsent');
      assert.ok(id);
      const view = await harness.send(consent, { headers: { Cookie: cookie } });
      const pageCookie = view.headers.getSetCookie().find(value => value.startsWith('JSESSIONID='))?.split(';', 1)[0];
      assert.ok(pageCookie);
      const headers = { Cookie: `${cookie}; ${pageCookie}` };
      const body = new URLSearchParams({ sessionDataKeyConsent: id, consent: decision,
        ...(openId && { user_claims_consent: 'true', consent_0: 'on' }),
      });
      const submit = new URL(openIdConsent.formPath, consent);
      const result = location(await harness.send(submit, { method: 'POST', headers, body }));
      assert.equal(result.origin + result.pathname, auth.redirectUri);
      assert.equal(result.searchParams.get('state'), state);
      assert.equal(result.searchParams.has('code'), decision === 'approve');
      const repeated = await harness.send(submit, { method: 'POST', headers, body });
      const error = location(repeated);
      assert.equal(error.origin, identityProviderOrigin);
      assert.equal(error.pathname, '/authenticationendpoint/oauth2_error.do');
      assert.deepEqual([...error.searchParams.keys()], wire.queryOrder);
      assert.equal(error.searchParams.get('oauthErrorCode'), wire.clientOmitted.code);
      assert.equal(error.searchParams.get('oauthErrorMsg'), wire.clientOmitted.description);
      assert.deepEqual([...repeated.headers.keys()], ['location']);
      assert.equal(await repeated.text(), '');

      const revisited = await harness.send(consent, { headers });
      assert.equal(revisited.status, 200);
      for (const [name, value] of Object.entries(openIdConsent.headers)) assert.equal(revisited.headers.get(name), value);
      assert.deepEqual(revisited.headers.getSetCookie(), []);
      const markup = await revisited.text();
      assert.equal([...markup.matchAll(/<form\b/g)].length, 1);
      assert.ok(markup.includes(`name="sessionDataKeyConsent" value="${id}"`));
      const expectedClaims = openId ? openIdConsent.requestedClaims.split(',').length : 0;
      assert.equal([...markup.matchAll(/name="consent_\d+"/g)].length, expectedClaims);
      assert.equal(markup.includes('name="user_claims_consent"'), openId);
    }
  }
});

test('OAuth consent without openid returns the staged outcome in each response mode', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3', [scope]);
  const contract = staging.browserAuthentication;
  for (const [decision, responseType, mode] of [
    ['approve', 'code', 'query'], ['approve', 'code', 'fragment'], ['approve', 'code', 'form_post'],
    ['deny', 'code', 'query'], ['deny', 'code', 'fragment'], ['deny', 'code', 'form_post'],
    ['approve', 'none', 'query'], ['deny', 'none', 'form_post'], ['approveAlways', 'code', 'query'],
  ] as const) {
    let headers = { Cookie: cookie };
    const fresh = decision === 'approveAlways';
    const start = new URL('/oauth2/authorize', identityProviderOrigin);
    start.search = harness.client.authorize('oauth-consent-state').search;
    start.searchParams.set('scope', scope);
    start.searchParams.set('prompt', fresh ? 'login consent' : 'consent');
    start.searchParams.set('response_type', responseType);
    start.searchParams.set('response_mode', mode);
    let response = await harness.send(start, fresh ? undefined : { headers });
    if (fresh) {
      const login = location(response);
      const picker = await harness.send(login);
      const waiting = location(await submitAuthentication(harness, browserSignInFields(await picker.text(), 'sop3')));
      const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
      const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
      response = await harness.send(location(approved));
      const session = response.headers.getSetCookie()[0]?.split(';')[0];
      assert.ok(session);
      headers = { Cookie: session };
    }
    const target = location(response);
    assert.equal(target.origin, identityProviderOrigin);
    assert.equal(target.pathname, contract.oauthConsent.path);
    assert.deepEqual([...target.searchParams.keys()], contract.oauthConsent.queryFields);
    assert.equal(target.searchParams.get('scope'), '');
    assert.equal(new URLSearchParams(target.searchParams.get('spQueryParams') ?? '').get('scope'), scope);
    const id = target.searchParams.get('sessionDataKeyConsent') ?? '';
    assert.match(id, uuid);
    const page = await harness.send(target, { headers });
    assert.equal(page.status, 200);
    for (const [name, value] of Object.entries(contract.openIdConsent.headers)) assert.equal(page.headers.get(name), value);
    const markup = await page.text();
    assert.match(markup, /<form id="consent-form" method="post" action="\/oauth2\/authorize">/);
    assert.doesNotMatch(markup, /name="user_claims_consent"/);
    assert.match(markup, /name="rememberApproval"/);
    const form = new URLSearchParams({
      ...(fresh && { rememberApproval: 'on' }), sessionDataKeyConsent: id, consent: decision,
    });
    assert.deepEqual([...form.keys()], fresh ? contract.oauthConsent.rememberedFormFields : contract.oauthConsent.formFields);
    const submitted = await harness.send(start.origin + contract.openIdConsent.formPath, { method: 'POST', headers, body: form });
    assert.equal(submitted.headers.get('Cache-Control'), null);
    assert.equal(submitted.headers.get('Set-Cookie'), null);
    let fields: URLSearchParams;
    if (mode === 'form_post') {
      assert.equal(submitted.status, 200);
      assert.equal(submitted.headers.get('Content-Type'), 'text/html');
      assert.equal(submitted.headers.get('Vary'), 'accept-encoding');
      assert.equal(submitted.headers.get('Location'), null);
      const responseForm = await submitted.text();
      assert.ok(responseForm.includes(`method="post" action="${auth.redirectUri}"`));
      fields = new URLSearchParams([...responseForm.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
        .map(([, name, value]): [string, string] => [name!, value!]));
      if (decision === 'deny') {
        assert.deepEqual([...fields.keys()], contract.openIdConsent.denyFormPostFields);
        assert.match(fields.get('session_state') ?? '', sessionStatePattern);
        fields.delete('session_state');
      }
    } else {
      const callback = location(submitted);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      fields = mode === 'fragment' ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
    }
    assert.equal(fields.get('state'), 'oauth-consent-state');
    if (decision === 'deny') assert.deepEqual(Object.fromEntries(fields), {
      ...contract.openIdConsent.denied, state: 'oauth-consent-state',
    });
    else if (responseType === 'none') assert.deepEqual([...fields.keys()], ['state']);
    else {
      assert.deepEqual([...fields.keys()], ['code', 'state']);
      const code = fields.get('code');
      assert.ok(code);
      const exchange = await harness.send(providerOrigin + '/idshub/token', {
        method: 'POST', headers: { Authorization: basicCredentials(auth.clientId, auth.clientSecret) },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri }),
      });
      assert.equal(exchange.status, 200);
      const token = await exchange.json() as Record<string, unknown>;
      assert.deepEqual(Object.keys(token), staging.authenticationToken.scopedFieldOrder);
      assert.equal(token.scope, scope);
      assert.equal(typeof token.access_token, 'string');
      assert.equal(token.id_token, undefined);
    }
  }

  const renewed = await authorize(harness, 'sop3', [scope]);
  const renewedProfile = await harness.client.exchange(renewed.code);
  assert.equal(renewedProfile.userType, 'SOP3');
  const explicitPrompt = new URL('/oauth2/authorize', identityProviderOrigin);
  explicitPrompt.search = harness.client.authorize('renewed-oauth-consent').search;
  explicitPrompt.searchParams.set('scope', scope);
  explicitPrompt.searchParams.set('prompt', 'consent');
  const renewedHeaders = { Cookie: renewed.cookie };
  const reopened = location(await harness.send(explicitPrompt, { headers: renewedHeaders }));
  assert.equal(reopened.pathname, contract.oauthConsent.path);
  const renewedContext = reopened.searchParams.get('sessionDataKeyConsent');
  assert.ok(renewedContext);
  assert.equal((await harness.send(reopened, { headers: renewedHeaders })).status, 200);
  const denied = location(await harness.send(explicitPrompt.origin + contract.openIdConsent.formPath, {
    method: 'POST', headers: renewedHeaders,
    body: new URLSearchParams({ sessionDataKeyConsent: renewedContext, consent: 'deny' }),
  }));
  assert.equal(denied.origin + denied.pathname, auth.redirectUri);
  assert.deepEqual(Object.fromEntries(denied.searchParams), {
    ...contract.openIdConsent.denied, state: 'renewed-oauth-consent',
  });
});

test('OpenID consent matches each response mode and carries Arabic in the request through the English consent page', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication.openIdConsent;
  const { cookie } = await authorize(harness, 'sop3', ['openid', scope]);
  for (const [mode, decision, expectedFields] of [
    ['fragment', 'approve', contract.allowFragmentFields],
    ['fragment', 'deny', contract.denyFragmentFields],
    ['form_post', 'approve', contract.allowFormPostFields],
    ['form_post', 'deny', contract.denyFormPostFields],
  ] as const) {
    const start = new URL('/oauth2/authorize', identityProviderOrigin);
    start.search = harness.client.authorize('consent-response-mode').search;
    start.searchParams.set('scope', `openid ${scope} ${scope}:profileType ${scope}:unifiedId`);
    start.searchParams.set('prompt', 'consent');
    start.searchParams.set('ui_locales', 'ar');
    start.searchParams.set('response_mode', mode);
    const headers = { Cookie: cookie };
    const target = location(await harness.send(start, { headers }));
    assert.equal(target.pathname, contract.path);
    const original = new URLSearchParams(target.searchParams.get('spQueryParams') ?? '');
    assert.equal(original.get('response_mode'), mode);
    assert.equal(original.get('ui_locales'), 'ar');
    assert.equal(original.get('scope'), start.searchParams.get('scope'));
    assert.equal(target.searchParams.get('requestedClaims'), contract.requestedClaims);
    const displayed = await harness.send(target, { headers });
    const markup = await displayed.text();
    assert.ok(markup.includes(`<html lang="${contract.pageLanguage}">`));
    assert.doesNotMatch(markup, /<html[^>]*dir="rtl"/);
    const sessionDataKeyConsent = target.searchParams.get('sessionDataKeyConsent');
    assert.ok(sessionDataKeyConsent);
    const result = await harness.send(start.origin + contract.formPath, {
      method: 'POST', headers, body: new URLSearchParams({ user_claims_consent: 'true', sessionDataKeyConsent, consent: decision }),
    });
    let fields: URLSearchParams;
    if (mode === 'form_post') {
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('Location'), null);
      assert.equal(result.headers.get('Content-Type'), 'text/html');
      assert.equal(result.headers.get('Vary'), 'accept-encoding');
      const form = await result.text();
      assert.ok(form.includes(`method="post" action="${auth.redirectUri}"`));
      fields = new URLSearchParams([...form.matchAll(/name="([^"]+)" value="([^"]*)"/g)]
        .map(([, name, value]): [string, string] => [name!, value!]));
    } else {
      const callback = location(result);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(callback.search, '');
      fields = new URLSearchParams(callback.hash.slice(1));
    }
    assert.deepEqual([...fields.keys()], expectedFields);
    assert.equal(fields.get('state'), 'consent-response-mode');
    if (fields.has('session_state')) {
      assert.match(fields.get('session_state') ?? '', sessionStatePattern);
      assert.notEqual(fields.get('session_state'), target.searchParams.get('session_state'));
    }
    if (decision === 'deny') {
      for (const [name, value] of Object.entries(contract.denied)) assert.equal(fields.get(name), value);
    } else assert.match(fields.get('code') ?? '', uuid);
  }
});
