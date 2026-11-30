import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appOrigin, auth, uuid, setup, assertResponse, redirectTo, authorizationContract, authorizationErrors, assertProviderAuthorizationError } from '../support/contract.js';
import { staging } from '../support/fixtures.js';

test('the authorization gateway rejects an omitted or blank client ID without a redirect', async () => {
  const harness = setup();
  const start = harness.client.authorize('gateway-client-error');
  start.searchParams.delete('client_id');
  await assertResponse(await harness.send(start), authorizationErrors.missingGatewayClient);
  for (const value of ['', ' ', '\u2003', '\u3000']) {
    start.searchParams.set('client_id', value);
    await assertResponse(await harness.send(start), authorizationErrors.missingGatewayClient);
  }
  for (const value of ['\t', '\r\n', ' \t ']) {
    start.searchParams.set('client_id', value);
    const response = await harness.send(start);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Content-Type'), 'text/html');
    assert.equal(response.headers.get('Pragma'), 'no-cache');
    assert.equal(response.headers.get('Location'), null);
  }
});

test('identity authorization distinguishes omitted, blank and unknown client IDs', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const { missingIdentityClient, blankIdentityClient, unknownClient, oauthError } = authorizationErrors;
  const start = harness.client.authorize('identity-client-error');
  const direct = new URL(entry.path, entry.origin);
  for (const [value, expected] of [
    [undefined, missingIdentityClient],
    ['', blankIdentityClient], [' ', blankIdentityClient], ['\t', blankIdentityClient],
    ['\r\n', blankIdentityClient], ['\u2003', blankIdentityClient], ['\u3000', blankIdentityClient],
    ['\u00a0', unknownClient], [' ' + auth.clientId + ' ', unknownClient],
  ] as const) {
    direct.search = start.search;
    if (value === undefined) direct.searchParams.delete('client_id');
    else direct.searchParams.set('client_id', value);
    if (value !== undefined && expected === unknownClient) {
      const forwarded = new URL(start);
      forwarded.searchParams.set('client_id', value);
      assert.equal(redirectTo(await harness.send(forwarded), entry, entry.origin).searchParams.get('client_id'), value);
    }
    const response = await harness.send(direct);
    const error = redirectTo(response, oauthError, entry.origin);
    assert.deepEqual([...error.searchParams.keys()], ['oauthErrorCode', 'oauthErrorMsg', 'crId']);
    assert.equal(error.searchParams.get('oauthErrorCode'), expected.code);
    assert.equal(error.searchParams.get('oauthErrorMsg'), expected.description);
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    assert.equal(response.headers.get('Cache-Control'), null);
    assert.equal(await response.text(), '');
  }
});

test('the authorization gateway forwards the first value of repeated query parameters once', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const state = 'original + state &= value';
  for (const secondClient of [auth.clientId, 'unregistered-client']) {
    const start = harness.client.authorize(state);
    start.searchParams.append('client_id', secondClient);
    start.searchParams.append('state', 'other-state');
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    assert.deepEqual(identity.searchParams.getAll('client_id'), [auth.clientId]);
    assert.deepEqual(identity.searchParams.getAll('state'), [state]);
    const login = redirectTo(await harness.send(identity), authorizationContract.login, entry.origin);
    assert.equal(login.searchParams.get('state'), state);
  }
});

test('direct identity authorization rejects every repeated parameter with an empty 400 and a Location', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const reason = 'Invalid authorization request with repeated parameters';
  for (const [name, duplicate] of [
    ['client_id', 'unregistered'], ['redirect_uri', auth.redirectUri + '/unknown'], ['state', 'discarded'],
    ['response_type', 'none'], ['scope', 'synthetic:extra'], ['acr_values', 'wrong'], ['ui_locales', 'ar'],
    ['prompt', 'login'], ['nonce', 'different'], ['opaque', 'discarded'],
  ]) {
    const start = harness.client.authorize('first + state');
    for (const [key, value] of Object.entries({ prompt: 'none', nonce: 'first-nonce', opaque: 'first', response_mode: 'form_post' })) {
      start.searchParams.set(key, value);
    }
    const identity = new URL(entry.path, entry.origin);
    identity.search = start.search;
    identity.searchParams.append(name!, duplicate!);
    const response = await harness.send(identity);
    assert.equal(response.status, 400, name);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    const callback = new URL(response.headers.get('Location')!);
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.equal(callback.hash, '');
    assert.deepEqual([...callback.searchParams], [['error_description', reason], ['state', 'first + state'], ['error', 'invalid_request']]);
  }

  const missing = new URL(entry.path, entry.origin);
  missing.search = '?state=first&state=second';
  const errorPage = redirectTo(await harness.send(missing), { status: 400, path: '/authenticationendpoint/oauth2_error.do' }, entry.origin);
  assert.equal(errorPage.searchParams.get('oauthErrorCode'), 'invalid_request');
  assert.equal(errorPage.searchParams.get('oauthErrorMsg'), reason);
  assert.match(errorPage.searchParams.get('crId') ?? '', uuid);
});

test('identity authorization returns staging errors when validation failures overlap', async () => {
  const harness = setup();
  const { entry, pkce } = authorizationContract;
  const request = harness.client.authorize('precedence-state');
  request.searchParams.set('scope', 'openid');
  const identity = new URL(entry.path, entry.origin);
  identity.search = request.search;
  identity.searchParams.set('client_id', 'synthetic-unknown');
  identity.searchParams.delete('redirect_uri');
  const providerError = redirectTo(await harness.send(identity), { status: 302, path: '/authenticationendpoint/oauth2_error.do' }, entry.origin);
  assert.equal(providerError.searchParams.get('oauthErrorMsg'), 'invalid.redirect.uri');

  const invalidPrompt = 'Invalid prompt variables passed with the authorization request';
  const missingNonce = "'response_type' contains 'id_token'; but 'nonce' parameter not found";
  const badPkce = { code_challenge: 'short', code_challenge_method: 'S256' };
  const hybrid = { response_type: 'code id_token' };
  const cases: [Record<string, string | null>, string, 'query' | 'fragment', string?][] = [
    [{ response_type: '', prompt: 'synthetic-unknown' }, authorizationErrors.responseType.missingDescription, 'query'],
    [{ response_type: 'synthetic-unknown', max_age: 'invalid' }, authorizationErrors.responseType.invalidDescription, 'query'],
    [{ max_age: 'invalid', request: 'synthetic-not-a-jwt' }, 'Invalid max_age parameter value sent in the authorization request.', 'query'],
    [{ request: 'synthetic-not-a-jwt', ...badPkce }, 'No Valid JWT is found for the Request Object.', 'query', 'invalid_request_object'],
    [{ ...badPkce, prompt: 'synthetic-unknown' }, pkce.challengeSyntaxError, 'query'],
    [{ ...hybrid, ...badPkce }, pkce.challengeSyntaxError, 'fragment'],
    [{ ...hybrid, prompt: 'synthetic-unknown' }, invalidPrompt, 'fragment'],
    [{ ...hybrid, prompt: 'synthetic-unknown', response_mode: 'form_post' }, invalidPrompt, 'fragment'],
    [{ acr_values: null, prompt: 'synthetic-unknown' }, invalidPrompt, 'query'],
    [{ ...hybrid, acr_values: 'synthetic-unknown' }, missingNonce, 'fragment'],
    [{ ...hybrid, prompt: 'none' }, missingNonce, 'fragment'],
  ];
  for (const [params, description, mode, error = 'invalid_request'] of cases) {
    identity.search = request.search;
    for (const [name, value] of Object.entries(params)) {
      if (value === null) identity.searchParams.delete(name);
      else identity.searchParams.set(name, value);
    }
    const response = await harness.send(identity);
    const callback = redirectTo(response, { status: 302 }, appOrigin);
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    const fields = mode === 'fragment' ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
    if (mode === 'fragment') assert.equal(callback.search, '');
    else assert.equal(callback.hash, '');
    assert.deepEqual([...fields], [['error_description', description], ['state', 'precedence-state'], ['error', error]]);
    assert.equal(response.headers.get('Cache-Control'), null);
    assert.equal(await response.text(), '');
  }

  identity.search = request.search;
  identity.searchParams.delete('acr_values');
  identity.searchParams.set('prompt', 'none');
  const retry = redirectTo(await harness.send(identity), authorizationErrors.unsupportedAcr, entry.origin);
  assert.deepEqual([...retry.searchParams.keys()], ['sp', 'tenantDomain', 'authFlowId']);
});

test('hybrid and ID-token requests check for OpenID scope before age and PKCE', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const state = 'scope-precedence';
  const hybridError = `Request with 'client_id' = '${auth.clientId}' has 'response_type' for 'hybrid flow'; but 'openid' scope not found.`;
  const idTokenError = "'response_type' contains 'id_token'; but 'openid' scope not found.";
  for (const [responseType, description] of [
    ['code id_token', hybridError], ['code token', hybridError], ['id_token token', idTokenError],
  ] as const) {
    const start = harness.client.authorize(state);
    start.searchParams.set('response_type', responseType);
    start.searchParams.set('max_age', 'invalid');
    start.searchParams.set('code_challenge', 'short');
    start.searchParams.set('code_challenge_method', 'S256');
    const identity = new URL(entry.path + start.search, entry.origin);
    const response = await harness.send(identity);
    const callback = redirectTo(response, { status: 302 }, appOrigin);
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.equal(callback.search, '');
    assert.deepEqual([...new URLSearchParams(callback.hash.slice(1))], [
      ['error_description', description], ['state', state], ['error', 'invalid_request'],
    ]);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');

    if (responseType === 'code id_token') {
      identity.searchParams.set('response_mode', 'form_post');
      const formPost = await harness.send(identity);
      assert.equal(formPost.status, 200);
      assert.deepEqual([...formPost.headers], [['content-type', 'text/html'], ['vary', 'accept-encoding']]);
      const html = await formPost.text();
      const inputs = [...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
        .map(([, field, value]) => [field, value!.replaceAll('&#39;', "'")]);
      assert.deepEqual(inputs, [['error', 'invalid_request'], ['error_description', description], ['state', state]]);
    }
  }
});

test('staging validates max_age as a signed 64-bit integer and preserves accepted decimal digits', async () => {
  const harness = setup();
  const { entry, login } = staging.browserAuthentication;
  const identity = new URL(entry.path, entry.origin);
  identity.search = harness.client.authorize('max-age-state').search;
  for (const value of [
    '', '0', '-1', '+1', '0001', '2147483648', '9223372036854775807', '-9223372036854775808',
    '٠', '١٠', '۱۰', '+١٠', '١0', '１０', '১২', '๑๒', '၁၂', '១២', '꯱꯲', '٩٢٢٣٣٧٢٠٣٦٨٥٤٧٧٥٨٠٧', '-٩٢٢٣٣٧٢٠٣٦٨٥٤٧٧٥٨٠٨',
  ]) {
    identity.searchParams.set('max_age', value);
    const opening = redirectTo(await harness.send(identity), { status: 302, path: login.path }, entry.origin);
    assert.equal(opening.searchParams.get('max_age'), value);
    assert.equal(opening.searchParams.get('forceAuth'), 'false');
  }
  for (const value of [
    'invalid', ' 1 ', '1.0', '\n10', '10\n', '10\r\n', '−10', '＋١٠', '¹', '𝟙', '𐒡𐒢',
    '9223372036854775808', '-9223372036854775809', '٩٢٢٣٣٧٢٠٣٦٨٥٤٧٧٥٨٠٨', '-٩٢٢٣٣٧٢٠٣٦٨٥٤٧٧٥٨٠٩',
  ]) {
    identity.searchParams.set('max_age', value);
    const rejected = redirectTo(await harness.send(identity), { status: 302 }, appOrigin);
    assert.deepEqual([...rejected.searchParams], [
      ['error_description', 'Invalid max_age parameter value sent in the authorization request.'],
      ['state', 'max-age-state'], ['error', 'invalid_request'],
    ]);
  }
});

test('request objects are validated when OpenID is requested', async () => {
  const harness = setup();
  const { entry, login } = staging.browserAuthentication;
  const start = harness.client.authorize('request-object-state');
  const identity = new URL(entry.path, entry.origin);
  identity.search = start.search;
  identity.searchParams.set('request', 'synthetic-invalid');
  identity.searchParams.set('request_uri', 'urn:example:synthetic');
  const forwarded = redirectTo(await harness.send(identity), { status: 302, path: login.path }, entry.origin);
  assert.equal(forwarded.searchParams.get('request'), 'synthetic-invalid');
  assert.equal(forwarded.searchParams.get('request_uri'), 'urn:example:synthetic');

  for (const [request, requestUri, error, description] of [
    ['synthetic-invalid', '', 'invalid_request_object', 'No Valid JWT is found for the Request Object.'],
    ['', 'urn:example:synthetic', 'invalid_request_uri', 'Unable to build the OIDC Request Object from:request_uri'],
    ['synthetic-invalid', 'urn:example:synthetic', 'invalid_request_uri', 'Both request and request_uri parameters can not be associated with the same authorization request.'],
  ] as const) {
    identity.searchParams.set('scope', 'openid');
    identity.searchParams.set('request', request);
    identity.searchParams.set('request_uri', requestUri);
    const callback = redirectTo(await harness.send(identity), { status: 302 }, appOrigin);
    assert.deepEqual(Object.fromEntries(callback.searchParams), { error_description: description, state: 'request-object-state', error });
  }
});

test('passive and invalid prompts reproduce the staging callback errors', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const state = 'Synthet1c/+== & next';
  const missingAuthentication = ['login_required', 'Authentication required'] as const;
  const invalidPrompt = 'Invalid prompt variables passed with the authorization request';
  const invalidCombination = "Invalid prompt variable combination. The value 'none' cannot be used with others prompts. Prompt: ";
  const cases = [
    ['none', 'query', state, ...missingAuthentication],
    ['none', 'fragment', state, ...missingAuthentication],
    ['none', 'synthetic-unknown', state, ...missingAuthentication],
    ['none', undefined, '', ...missingAuthentication],
    ['none', undefined, undefined, ...missingAuthentication],
    ['synthetic-unknown', undefined, state, 'invalid_request', invalidPrompt],
    ['\u00a0login\u00a0', undefined, state, 'invalid_request', invalidPrompt],
    ['\u2003login\u2003', undefined, state, 'invalid_request', invalidPrompt],
    ['consent\u00a0login', undefined, state, 'invalid_request', invalidPrompt],
    ['none login', undefined, state, 'invalid_request', invalidCombination],
    ['none none', undefined, state, 'invalid_request', invalidCombination],
    ['unknown none', undefined, state, 'invalid_request', invalidCombination],
  ] as const;
  for (const [prompt, responseMode, inputState, error, description] of cases) {
    const start = harness.client.authorize('fixture-state');
    start.searchParams.set('prompt', prompt);
    if (inputState === undefined) start.searchParams.delete('state');
    else start.searchParams.set('state', inputState);
    if (responseMode !== undefined) start.searchParams.set('response_mode', responseMode);
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    const response = await harness.send(identity);
    const callback = redirectTo(response, { status: 302 }, appOrigin);
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.equal(callback.hash, '');
    assert.deepEqual([...callback.searchParams.keys()], ['error_description', ...(inputState ? ['state'] : []), 'error']);
    assert.equal(callback.searchParams.get('state'), inputState || null);
    assert.equal(callback.searchParams.get('error'), error);
    assert.equal(callback.searchParams.get('error_description'), description);
    assert.equal(response.headers.get('cache-control'), null);
    assert.equal(await response.text(), '');
  }
});

test('gateway rejects prompt control whitespace and direct authorization preserves it', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  for (const [prompt, forceAuth] of [['login\tconsent', 'true'], ['\tlogin\t', 'false'], ['none\nconsent', null]] as const) {
    const start = harness.client.authorize('prompt-whitespace');
    start.searchParams.set('prompt', prompt);
    const gateway = await harness.send(start);
    assert.equal(gateway.status, 403);
    assert.equal(gateway.headers.get('Content-Type'), 'text/html');
    assert.equal(gateway.headers.get('Pragma'), 'no-cache');
    assert.equal(gateway.headers.get('Location'), null);
    const direct = new URL(entry.path + start.search, entry.origin);
    if (forceAuth === null) {
      const callback = redirectTo(await harness.send(direct), { status: 302 }, appOrigin);
      assert.equal(callback.searchParams.get('error'), 'invalid_request');
      assert.equal(callback.searchParams.get('error_description'),
        "Invalid prompt variable combination. The value 'none' cannot be used with others prompts. Prompt: ");
      continue;
    }
    const opening = redirectTo(await harness.send(direct), { status: 302, path: login.path }, entry.origin);
    assert.equal(opening.searchParams.get('prompt'), prompt);
    assert.equal(opening.searchParams.get('forceAuth'), forceAuth);
    assert.equal(opening.searchParams.get('passiveAuth'), 'false');
  }
});

test('early authorization validation sends form_post errors through the default query or fragment carrier', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const scenarios = [
    [{ prompt: 'synthetic-unknown' }, 'invalid_request', 'Invalid prompt variables passed with the authorization request'],
    [{ prompt: 'none login' }, 'invalid_request',
      "Invalid prompt variable combination. The value 'none' cannot be used with others prompts. Prompt: "],
    [{ max_age: '1.5' }, 'invalid_request', 'Invalid max_age parameter value sent in the authorization request.'],
    [{ code_challenge: 'short', code_challenge_method: 'S256' }, 'invalid_request', 'Code challenge used is not up to RFC 7636 specifications.'],
    [{ request: 'synthetic-malformed' }, 'invalid_request_object', 'No Valid JWT is found for the Request Object.'],
    [{ request_uri: 'urn:synthetic:unregistered' }, 'invalid_request_uri', 'Unable to build the OIDC Request Object from:request_uri'],
  ] as const;
  for (const responseType of ['code', 'code id_token']) {
    for (const [parameters, error, description] of scenarios) {
      const start = harness.client.authorize('validation-state');
      start.searchParams.set('response_type', responseType);
      start.searchParams.set('response_mode', 'form_post');
      start.searchParams.set('scope', 'openid urn:uae:digitalid:profile:general');
      start.searchParams.set('nonce', 'synthetic-nonce');
      for (const [key, value] of Object.entries(parameters)) start.searchParams.set(key, value);
      const response = await harness.send(new URL(entry.path + start.search, entry.origin));
      const callback = redirectTo(response, { status: 302 }, appOrigin);
      assert.equal(response.headers.get('Content-Type'), null);
      assert.equal(await response.text(), '');
      const fragment = responseType.includes('id_token');
      assert.equal(fragment ? callback.search : callback.hash, '');
      const fields = fragment ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
      assert.deepEqual([...fields], [['error_description', description], ['state', 'validation-state'], ['error', error]]);
    }
  }
});

test('authorization requires a nonblank nonce for ID-token response types', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const description = "'response_type' contains 'id_token'; but 'nonce' parameter not found";
  for (const responseType of ['id_token', 'code id_token']) {
    for (const nonce of [undefined, '', '  ']) {
      for (const mode of ['query', 'form_post']) {
        const start = harness.client.authorize('nonce-state');
        start.searchParams.set('scope', 'openid urn:uae:digitalid:profile:general');
        start.searchParams.set('response_type', responseType);
        start.searchParams.set('response_mode', mode);
        start.searchParams.set('prompt', 'none');
        if (nonce !== undefined) start.searchParams.set('nonce', nonce);
        const response = await harness.send(new URL(entry.path + start.search, entry.origin));
        if (mode === 'form_post') {
          assert.equal(response.status, 200);
          assert.equal(response.headers.get('Content-Type'), 'text/html');
          const inputs = [...(await response.text()).matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
            .map(([, field, input]) => [field, input!.replaceAll('&#39;', "'")]);
          assert.deepEqual(inputs, [['error', 'invalid_request'], ['error_description', description], ['state', 'nonce-state']]);
        } else {
          const callback = redirectTo(response, { status: 302 }, appOrigin);
          assert.equal(callback.search, '');
          assert.deepEqual([...new URLSearchParams(callback.hash.slice(1))],
            [['error_description', description], ['state', 'nonce-state'], ['error', 'invalid_request']]);
        }
      }
    }
  }
});

test('the direct identity authorization endpoint exposes staging HEAD and OPTIONS behavior', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const start = harness.client.authorize('head-state');
  const identity = new URL(entry.path + start.search, entry.origin);
  const head = await harness.send(identity, { method: 'HEAD' });
  const callback = redirectTo(head, { status: 302 }, appOrigin);
  assert.deepEqual([...callback.searchParams], [
    ['error_description', 'Method not correct.'], ['state', 'head-state'], ['error', 'invalid_request'],
  ]);
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('content-type'), null);
  assert.equal(head.headers.get('cache-control'), null);

  const options = await harness.send(identity, { method: 'OPTIONS' });
  assert.equal(options.status, 200);
  assert.equal(options.headers.get('allow'), 'POST,GET,OPTIONS,HEAD');
  assert.equal(options.headers.get('content-type'), null);
  assert.equal(await options.text(), '');
});

test('identity authorization validates response type before HEAD and preserves the staged error carrier', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const { responseTypes, laterValidationSamples, formPost } = staging.identityAuthorizationHead;
  const state = 'synthetic-head-carrier';
  const start = harness.client.authorize(state);
  start.searchParams.set('scope', 'openid urn:uae:digitalid:profile:general');
  const sendHead = (fields: URLSearchParams) => {
    const url = new URL(entry.path, entry.origin);
    url.search = fields.toString();
    return harness.send(url, { method: 'HEAD', headers: { Accept: 'text/html' } });
  };
  const assertHeadRedirect = async (fields: URLSearchParams, carrier: string, description: string, status = 302) => {
    const response = await sendHead(fields);
    const callback = redirectTo(response, { status }, appOrigin);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    const fragment = carrier === 'fragment';
    assert.equal(fragment ? callback.search : callback.hash, '');
    const result = fragment ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
    const echoedState = fields.get('state');
    assert.deepEqual([...result], [
      ['error_description', description], ...(echoedState ? [['state', echoedState]] : []), ['error', 'invalid_request'],
    ]);
  };

  for (const { type, carrier, description } of responseTypes) {
    const fields = new URLSearchParams(start.search);
    if (type === null) fields.delete('response_type');
    else fields.set('response_type', type);
    fields.set('response_mode', 'query');
    await assertHeadRedirect(fields, carrier, description);
    fields.set('response_mode', 'fragment');
    await assertHeadRedirect(fields, carrier, description);

    fields.set('response_mode', 'form_post');
    const response = await sendHead(fields);
    assert.equal(response.status, formPost.status);
    assert.deepEqual([...response.headers], [['content-type', formPost.contentType], ['vary', formPost.vary]]);
    assert.equal(await response.text(), '');
  }

  for (const sample of laterValidationSamples) {
    const fields = new URLSearchParams(start.search);
    for (const [key, value] of Object.entries(sample)) fields.set(key, value);
    await assertHeadRedirect(fields, 'query', 'Method not correct.');
  }

  const noState = new URLSearchParams(start.search);
  noState.delete('state');
  noState.set('response_mode', 'fragment');
  await assertHeadRedirect(noState, 'query', 'Method not correct.');

  const repeatedState = new URLSearchParams(start.search);
  repeatedState.append('state', 'second-synthetic');
  await assertHeadRedirect(repeatedState, 'query', 'Invalid authorization request with repeated parameters', 400);

  for (const [field, expected] of [
    ['client_id', authorizationErrors.missingIdentityClient], ['redirect_uri', authorizationErrors.missingRedirect],
  ] as const) {
    const fields = new URLSearchParams(start.search);
    fields.delete(field);
    fields.set('response_mode', 'form_post');
    const response = await sendHead(fields);
    const error = redirectTo(response, authorizationErrors.oauthError, entry.origin);
    assert.deepEqual([...error.searchParams.keys()], ['oauthErrorCode', 'oauthErrorMsg', 'crId']);
    assert.equal(error.searchParams.get('oauthErrorCode'), expected.code);
    assert.equal(error.searchParams.get('oauthErrorMsg'), expected.description);
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    assert.equal(await response.text(), '');
  }
});

for (const [field, value, failure, directIdentity] of [
  ['client_id', 'unregistered-client', 'unknownClient'],
  ['client_id', undefined, 'missingIdentityClient', true],
  ['redirect_uri', undefined, 'missingRedirect'],
  ['redirect_uri', '', 'missingRedirect'],
] as [string, string | undefined, 'unknownClient' | 'missingIdentityClient' | 'missingRedirect', boolean?][]) {
  test(`authorization rejects ${field}=${value ?? '(omitted)'} on the provider error page`, async () => {
    const harness = setup();
    const start = harness.client.authorize('provider-registration-error');
    if (value === undefined) start.searchParams.delete(field);
    else start.searchParams.set(field, value);
    start.searchParams.set('ui_locales', 'ar');
    const { entry } = authorizationContract;
    const identity = directIdentity ? new URL(entry.path + start.search, entry.origin)
      : redirectTo(await harness.send(start), entry, entry.origin);
    const response = await harness.send(identity);
    const error = redirectTo(response, authorizationErrors.oauthError, entry.origin);
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    assert.equal(error.searchParams.get('oauthErrorCode'), authorizationErrors[failure].code);
    assert.equal(error.searchParams.get('oauthErrorMsg'), authorizationErrors[failure].description);
    const html = await assertProviderAuthorizationError(harness, error);
    assert.ok(html.includes(authorizationErrors.page.detailsLabel));
  });
}

test('the client alias in the mobile fallback example returns the staged provider error', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  const start = harness.client.authorize('mobile-guide-fallback');
  start.searchParams.set('client_id', 'sandbox_web_stage');
  const gateway = await harness.send(start);
  const identity = redirectTo(gateway, entry, entry.origin);
  assert.equal(identity.searchParams.get('client_id'), 'sandbox_web_stage');
  assert.equal(await gateway.text(), '');

  for (const url of [identity, new URL(entry.path + start.search, entry.origin)]) {
    const response = await harness.send(url);
    const error = redirectTo(response, authorizationErrors.oauthError, entry.origin);
    assert.deepEqual([...error.searchParams.keys()], staging.identityAuthorizationResumeErrors.queryOrder);
    assert.equal(error.searchParams.get('oauthErrorCode'), authorizationErrors.unknownClient.code);
    assert.equal(error.searchParams.get('oauthErrorMsg'), authorizationErrors.unknownClient.description);
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
  }
});

test('unregistered callbacks use the documented provider error for a callback mismatch', async () => {
  const harness = setup();
  const { entry } = authorizationContract;
  for (const callback of [auth.redirectUri + '/unregistered', 'https://example.invalid/callback']) {
    const start = harness.client.authorize('provider-registration-error');
    start.searchParams.set('redirect_uri', callback);
    start.searchParams.set('response_mode', 'form_post');
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    const response = await harness.send(identity);
    const error = redirectTo(response, authorizationErrors.oauthError, entry.origin);
    assert.deepEqual([...error.searchParams.keys()], ['oauthErrorCode', 'oauthErrorMsg', 'crId']);
    assert.equal(error.searchParams.get('oauthErrorCode'), 'invalid_callback');
    assert.equal(error.searchParams.get('oauthErrorMsg'), 'callback.not.match');
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    assert.equal(await response.text(), '');
    const page = await assertProviderAuthorizationError(harness, error);
    assert.ok(page.includes('callback.not.match'));
  }
});

for (const responseType of [undefined, '', 'unsupported-fixture']) {
  test(`authorization returns the staging OAuth error for response_type=${responseType ?? '(omitted)'}`, async () => {
    const harness = setup();
    const start = harness.client.authorize('response-type-error');
    if (responseType === undefined) start.searchParams.delete('response_type');
    else start.searchParams.set('response_type', responseType);
    const { entry } = authorizationContract;
    const identity = redirectTo(await harness.send(start), entry, entry.origin);
    const error = authorizationErrors.responseType;
    const callback = redirectTo(await harness.send(identity), error, appOrigin);
    assert.equal(callback.origin + callback.pathname, auth.redirectUri);
    assert.equal(callback.searchParams.get('state'), 'response-type-error');
    assert.equal(callback.searchParams.get('error'), error.code);
    assert.equal(callback.searchParams.get('error_description'), responseType ? error.invalidDescription : error.missingDescription);
  });
}

test('staging requires exact response type values and ordering', async () => {
  const harness = setup();
  const { entry, login } = authorizationContract;
  const error = authorizationErrors.responseType;
  const start = harness.client.authorize('response-type-order');
  start.searchParams.set('scope', 'openid');
  start.searchParams.set('nonce', 'response-type-nonce');
  const invalid = [
    ' code ', 'CODE', 'code code', 'id_token code', 'code  id_token', 'code\u00a0id_token',
    'token code id_token', 'code token id_token', 'id_token token code', 'token id_token code', 'id_token code token',
    'token id_token', ' id_token ', ' token ', ' none ', ' device ', 'code unknown', ' ',
    'code\tid_token', 'code\nid_token', 'code\rid_token',
  ];
  const accepted = ['code', 'code id_token', 'code id_token token', 'id_token token', 'token', 'none', 'device'];
  for (const type of [...invalid, ...accepted]) {
    start.searchParams.set('response_type', type);
    const gateway = await harness.send(start);
    if (/[\t\n\r]/.test(type)) {
      assert.equal(gateway.status, 403);
      assert.equal(gateway.headers.get('Content-Type'), 'text/html');
      assert.equal(gateway.headers.get('Pragma'), 'no-cache');
    } else {
      assert.equal(redirectTo(gateway, entry, entry.origin).searchParams.get('response_type'), type);
    }
    const direct = new URL(entry.path + start.search, entry.origin);
    const response = await harness.send(direct);
    if (accepted.includes(type)) {
      assert.equal(redirectTo(response, { status: 302, path: login.path }, entry.origin).searchParams.get('response_type'), type);
    } else {
      const callback = redirectTo(response, error, appOrigin);
      assert.equal(callback.hash, '');
      assert.deepEqual([...callback.searchParams], [
        ['error_description', error.invalidDescription], ['state', 'response-type-order'], ['error', error.code],
      ]);
    }
  }
});
