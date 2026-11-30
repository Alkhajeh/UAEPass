import assert from 'node:assert/strict';
import { test } from 'node:test';
import { identityProviderOrigin, providerOrigin as origin } from '../../src/index.js';
import { Buffer } from 'node:buffer';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../support/browser-auth.js';
import {
  appOrigin, auth, uuid, setup, assertRequest, assertResponse, redirectTo, authorize, exchangeAt, openLogin,
  signingBrowser, submitAuthentication, type TokenResponse,
} from '../support/contract.js';
import { item, staging, personas } from '../support/fixtures.js';

// Token exchange and UserInfo: credentials, code and token lifetimes, and profile claims.

test('OAuth exchange and resident SOP3 UserInfo match staging under the four observed profile scope sets', async () => {
  const tokenContract = staging.authenticationToken;
  const profileContract = staging.residentSop3UserInfo;

  for (const scopes of profileContract.scopeSets) {
    const harness = setup();
    const { code } = await authorize(harness, 'sop3', scopes);
    const profile = await harness.client.exchange(code);
    const token = exchangeAt(harness, 0);
    const userInfo = exchangeAt(harness, 1);

    const params = assertRequest(token.request, tokenContract.request);
    assert.equal(params.get('grant_type'), 'authorization_code');
    assert.equal(params.get('code'), code);
    assert.equal(params.get('redirect_uri'), auth.redirectUri);
    const tokens = await assertResponse(token.response, tokenContract);
    assert.ok(tokens.access_token);
    assert.equal(tokens.token_type.toLowerCase(), 'bearer');
    assert.equal(tokens.expires_in, tokenContract.freshLifetimeSeconds);
    assert.equal(tokens.scope, scopes.join(' '));

    assertRequest(userInfo.request, profileContract.request);
    assert.equal(userInfo.request.headers.get('authorization'), `Bearer ${tokens.access_token}`);
    assert.deepEqual(await assertResponse(userInfo.response, profileContract), profile);
    assert.deepEqual(profile, personas.sop3.profile);
    assert.match(profile.uuid, uuid);
    assert.equal(profile.uuid === profile.sub, profileContract.identity.uuidEqualsSub);
    assert.match(profile.idn ?? '', new RegExp(`^\\d{${profileContract.identity.idnDigits}}$`));
    assert.equal(profile.userType, profileContract.identity.userType);
  }
});

/** One recorded authentication error. */
interface AuthenticationError {
  status: number;
  error: string;
  description?: string;
}

async function assertAuthenticationError(response: Response, expected: AuthenticationError, extraHeaders: Record<string, string> = {}) {
  const { headers, body, clientChallenge } = staging.authenticationErrors;
  const actual = await assertResponse(response, {
    status: expected.status, body,
    headers: { ...headers, ...(expected.error === 'invalid_client' && { 'www-authenticate': clientChallenge }), ...extraHeaders },
  });
  assert.deepEqual(actual, { error: expected.error, error_description: expected.description });
  return actual as Record<string, unknown>;
}

test('OAuth codes are single use and codes and tokens expire at their own deadlines', async () => {
  const harness = setup();
  const { code } = await authorize(harness, 'sop3');
  await harness.client.exchange(code);
  const token = exchangeAt(harness, 0);
  const userInfo = exchangeAt(harness, 1);
  const { inactiveGrant, expiredGrant, invalidToken } = staging.authenticationErrors;

  const reused = await harness.send(token.request);
  await assertAuthenticationError(reused, inactiveGrant);

  const { code: unusedCode } = await authorize(harness, 'sop3');
  const { code: expiredCode } = await authorize(harness, 'sop3');
  const exchangeUrl = new URL(token.request.url);
  const { authorizationCodeLifetimeSeconds, minimumRemainingCodeValidityMs } = staging.authenticationToken;
  const latestAcceptedAgeMs = authorizationCodeLifetimeSeconds * 1000 - minimumRemainingCodeValidityMs;
  harness.advance(latestAcceptedAgeMs);
  exchangeUrl.searchParams.set('code', unusedCode);
  assert.equal((await harness.send(exchangeUrl, { method: 'POST', headers: token.request.headers })).status, 200);

  harness.advance(1);
  exchangeUrl.searchParams.set('code', expiredCode);
  const expired = await harness.send(exchangeUrl, { method: 'POST', headers: token.request.headers });
  await assertAuthenticationError(expired, expiredGrant);

  const lifetimeMs = staging.authenticationToken.freshLifetimeSeconds * 1000;
  const minimumRemaining = staging.authenticationIntrospection.expiry.minimumRemainingValidityMs;
  harness.advance(lifetimeMs - minimumRemaining - latestAcceptedAgeMs - 2);
  assert.equal((await harness.send(userInfo.request)).status, 200);
  harness.advance(1);
  const expiredToken = await harness.send(userInfo.request);
  await assertAuthenticationError(expiredToken, invalidToken);

  const { code: renewalCode } = await authorize(harness, 'sop3');
  exchangeUrl.searchParams.set('code', renewalCode);
  const renewed = await harness.send(exchangeUrl, { method: 'POST', headers: token.request.headers });
  assert.equal(renewed.status, 200);
  const { access_token, expires_in } = await renewed.json() as TokenResponse;
  assert.notEqual(access_token, (await token.response.json() as TokenResponse).access_token);
  assert.equal(expires_in, staging.authenticationToken.freshLifetimeSeconds);
});

test('both token endpoints share the authorization-code deadline and return the same expiry error', async () => {
  for (const { path, acceptedAgeMs, expiredAgeMs, successHeaders } of staging.authenticationToken.observedCodeExpiry) {
    const endpoint = new URL(path, path.startsWith('/oauth2/') ? identityProviderOrigin : origin);
    const harness = setup();
    const { code } = await authorize(harness, 'sop3');
    const { code: unused } = await authorize(harness, 'sop3');
    const headers = { Authorization: 'Basic ' + Buffer.from(`${auth.clientId}:${auth.clientSecret}`).toString('base64') };
    const exchange = (currentCode: string) => harness.send(endpoint, {
      method: 'POST', headers,
      body: new URLSearchParams({ grant_type: 'authorization_code', code: currentCode, redirect_uri: auth.redirectUri }),
    });
    const lastPossibleAcceptedAge = item(acceptedAgeMs, 1);
    const firstPossibleExpiredAge = item(expiredAgeMs, 0);
    harness.advance(lastPossibleAcceptedAge);
    const accepted = await exchange(code);
    assert.equal(accepted.status, 200);
    for (const [name, value] of Object.entries(successHeaders)) assert.equal(accepted.headers.get(name), value, name);
    assert.equal(typeof (await accepted.json() as TokenResponse).access_token, 'string');

    harness.advance(firstPossibleExpiredAge - lastPossibleAcceptedAge);
    const expired = await exchange(unused);
    assert.equal(expired.headers.get('Cache-Control'), null);
    assert.equal(expired.headers.get('Pragma'), null);
    assert.equal(expired.headers.get('WWW-Authenticate'), null);
    assert.equal(expired.headers.get('Expires'), null);
    await assertAuthenticationError(expired, staging.authenticationErrors.expiredGrant);
    await assertAuthenticationError(await exchange(code), staging.authenticationErrors.inactiveGrant);
  }
});

test('both token endpoints start the code deadline when the callback is issued', async () => {
  const contract = staging.browserAuthentication;
  const { authorizationCodeLifetimeSeconds, minimumRemainingCodeValidityMs } = staging.authenticationToken;
  const latestAcceptedAgeMs = authorizationCodeLifetimeSeconds * 1000 - minimumRemainingCodeValidityMs;
  const credentials = Buffer.from(`${auth.clientId}:${auth.clientSecret}`).toString('base64');
  for (const endpoint of [origin + '/idshub/token', identityProviderOrigin + '/oauth2/token']) {
    const harness = setup();
    const { html } = await openLogin(harness, harness.client.authorize('delayed-approval'));
    harness.advance(100_000);
    const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
    const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
    const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
    const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
    const resume = redirectTo(approved, contract.resume, contract.entry.origin);

    harness.advance(75_000);
    const issued = await harness.send(resume);
    const code = redirectTo(issued, contract.success, appOrigin).searchParams.get('code');
    assert.ok(code);
    const cookie = issued.headers.get('Set-Cookie')?.split(';', 1)[0];
    assert.ok(cookie);
    const ssoEntry = redirectTo(await harness.send(harness.client.authorize('second-code')), contract.entry, contract.entry.origin);
    const ssoReturn = await harness.send(ssoEntry, { headers: { Cookie: cookie } });
    const secondCode = redirectTo(ssoReturn, contract.success, appOrigin).searchParams.get('code');
    assert.ok(secondCode);
    assert.notEqual(secondCode, code);
    const exchange = (currentCode: string) => harness.send(endpoint, {
      method: 'POST', headers: { Authorization: 'Basic ' + credentials },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: currentCode, redirect_uri: auth.redirectUri }),
    });

    harness.advance(latestAcceptedAgeMs);
    const accepted = await exchange(code);
    assert.equal(accepted.status, 200);
    assert.equal(typeof (await accepted.json() as TokenResponse).access_token, 'string');
    harness.advance(1);
    await assertAuthenticationError(await exchange(secondCode), staging.authenticationErrors.expiredGrant);
    await assertAuthenticationError(await exchange(code), staging.authenticationErrors.inactiveGrant);
    harness.advance(1200);
    await assertAuthenticationError(await exchange(secondCode), staging.authenticationErrors.expiredGrant);
  }
});

test('a new SSO code returns the same live token with its remaining lifetime', async () => {
  const harness = setup();
  const { code, cookie } = await authorize(harness, 'sop3');
  const contract = staging.browserAuthentication;
  const { freshLifetimeSeconds: lifetime, observedReuse } = staging.authenticationToken;
  const redeemed = async (currentCode: string) => {
    const index = harness.traffic.length;
    await harness.client.exchange(currentCode);
    return await exchangeAt(harness, index).response.json() as TokenResponse;
  };
  const ssoCode = async (state: string) => {
    const start = harness.client.authorize(state);
    const entry = redirectTo(await harness.send(start), contract.entry, contract.entry.origin);
    const approved = await harness.send(entry, { headers: { Cookie: cookie } });
    const callback = redirectTo(approved, contract.success, appOrigin);
    assert.equal(callback.searchParams.get('state'), state);
    const ssoCode = callback.searchParams.get('code');
    assert.ok(ssoCode);
    return ssoCode;
  };

  const initial = await redeemed(code);
  const elapsed = observedReuse.ssoExchangeDelaySeconds;
  harness.advance(elapsed * 1000);
  const secondCode = await ssoCode('new-sso-code');
  assert.equal(secondCode !== code, observedReuse.codesDiffer);
  const repeated = await redeemed(secondCode);
  assert.equal(repeated.access_token === initial.access_token, observedReuse.sameAccessToken);
  assert.equal(repeated.scope, initial.scope);
  assert.equal(repeated.expires_in, lifetime - elapsed);

  const activityInterval = contract.idleSso.simulatorIdleSeconds / 2;
  let remaining = lifetime - elapsed;
  while (remaining > activityInterval) {
    harness.advance(activityInterval * 1000);
    await ssoCode('active-sso-between-token-exchanges');
    remaining -= activityInterval;
  }
  harness.advance(remaining * 1000);
  const renewed = await redeemed(await ssoCode('renewed-sso-code'));
  assert.notEqual(renewed.access_token, initial.access_token);
  assert.equal(renewed.expires_in, lifetime);
});

test('auth rejects missing token-exchange credentials and bad grant types and returns empty UserInfo without a token', async () => {
  const harness = setup();
  const { authenticationErrors: errors, authenticationToken, residentSop3UserInfo } = staging;
  await assertResponse(await harness.send(residentSop3UserInfo.request.path), errors.missingUserInfoToken);
  const exchange = new URL(authenticationToken.request.path, origin);
  exchange.search = String(new URLSearchParams({
    grant_type: 'authorization_code', redirect_uri: auth.redirectUri, code: 'synthetic-unissued-code',
  }));
  const contentType = { 'Content-Type': authenticationToken.request.contentType };
  const unauthorized = await harness.send(exchange, { method: 'POST', headers: contentType });
  await assertAuthenticationError(unauthorized, errors.missingCredentials);
  exchange.searchParams.set('grant_type', 'not-a-real-grant');
  const unsupported = await harness.send(exchange, { method: 'POST', headers: contentType });
  assert.deepEqual(await assertResponse(unsupported, {
    ...errors.unsupportedGrant, headers: errors.headers, body: { error: 'string' },
  }), { error: errors.unsupportedGrant.error });
});

test('token exchange matches the credential rejection headers and body shapes', async () => {
  const harness = setup();
  const errors = staging.authenticationErrors;
  const exchange = new URL(staging.authenticationToken.request.path, origin);
  exchange.search = String(new URLSearchParams({ grant_type: 'authorization_code', code: 'synthetic-unissued-code', redirect_uri: auth.redirectUri }));
  const basic = (user: string, secret: string) => 'Basic ' + Buffer.from(`${user}:${secret}`).toString('base64');
  const unknown = 'simulator-unregistered-client';
  const send = (authorization: string | undefined, body?: URLSearchParams, query: Record<string, string> = {}) => {
    const target = new URL(exchange);
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    return harness.send(target, {
      method: 'POST', ...(authorization !== undefined && { headers: { Authorization: authorization } }), ...(body && { body }),
    });
  };
  await assertAuthenticationError(await send('Bearer synthetic-unissued-token'), errors.missingCredentials);
  await assertAuthenticationError(await send(basic(unknown, 'synthetic-value')), errors.unknownClient);
  const incorrectCredentials = await assertAuthenticationError(await send(basic(auth.clientId, 'wrong-secret')), errors.incorrectCredentials);
  assert.deepEqual(Object.keys(incorrectCredentials), staging.authenticationToken.errorFieldOrder);
  await assertAuthenticationError(await send(basic(auth.clientId, '')), errors.missingCredentials);
  await assertAuthenticationError(await send(undefined, new URLSearchParams({ client_id: unknown })), errors.unknownClient);
  await assertAuthenticationError(await send(basic(auth.clientId, auth.clientSecret),
    new URLSearchParams({ client_id: unknown, client_secret: 'synthetic-value' })), errors.invalidGrant);

  const queryCredentials = { client_id: auth.clientId, client_secret: auth.clientSecret };
  await assertAuthenticationError(await send(undefined, undefined, queryCredentials), errors.invalidGrant);
  await assertAuthenticationError(await send(undefined, undefined, { client_id: auth.clientId }), errors.missingCredentials);
  await assertAuthenticationError(await send(undefined, undefined, { client_id: unknown }), errors.unknownClient);
  await assertAuthenticationError(await send(undefined, new URLSearchParams({ client_id: unknown }), queryCredentials), errors.unknownClient);
  await assertAuthenticationError(await send(undefined, new URLSearchParams(queryCredentials),
    { client_id: unknown, client_secret: 'synthetic-value' }), errors.invalidGrant);
  await assertAuthenticationError(await send(undefined,
    new URLSearchParams({ client_secret: auth.clientSecret }), { client_id: auth.clientId }), errors.missingCredentials);
  await assertAuthenticationError(await send(undefined, new URLSearchParams({ client_id: auth.clientId }), queryCredentials),
    errors.missingCredentials);

  const malformed = await send('Basic not-base64!!!');
  assert.equal(malformed.status, errors.malformedBasic.status);
  assert.equal(malformed.headers.get('Content-Type'), errors.malformedBasic.contentType);
  assert.equal(malformed.headers.get('WWW-Authenticate'), null);
  await assert.rejects(malformed.json(), SyntaxError);
  const empty = await send('Basic');
  assert.equal(empty.status, errors.emptyBasic.status);
  assert.equal(empty.headers.get('Content-Type'), errors.emptyBasic.contentType);
  assert.equal(empty.headers.get('WWW-Authenticate'), null);
  assert.ok((await empty.text()).length > 0);
});

test('token exchange matches missing parameters and the query/form precedence observed in staging', async () => {
  const harness = setup();
  const errors = staging.authenticationErrors;
  const originUrl = new URL(staging.authenticationToken.request.path, origin);
  const params = { grant_type: 'authorization_code', code: 'synthetic-unissued-code', redirect_uri: auth.redirectUri };
  const authorization = 'Basic ' + Buffer.from(`${auth.clientId}:${auth.clientSecret}`).toString('base64');
  const send = (query: Record<string, string>, body?: Record<string, string>) => {
    const target = new URL(originUrl);
    target.search = String(new URLSearchParams(query));
    return harness.send(target, { method: 'POST', headers: { Authorization: authorization }, ...(body && { body: new URLSearchParams(body) }) });
  };

  const missingCode = await assertAuthenticationError(await send({ grant_type: params.grant_type }), errors.missingCode,
    { expires: new Date(harness.now()).toUTCString() });
  assert.deepEqual(Object.keys(missingCode), staging.authenticationToken.missingCodeFieldOrder);
  const missingRedirect = await assertAuthenticationError(await send({ grant_type: params.grant_type, code: params.code }), errors.missingRedirect);
  assert.deepEqual(Object.keys(missingRedirect), staging.authenticationToken.errorFieldOrder);
  await assertAuthenticationError(await send(params), errors.invalidGrant);
  await assertAuthenticationError(await send({}, params), errors.invalidGrant);
  await assertAuthenticationError(await send({ grant_type: params.grant_type }, { code: params.code, redirect_uri: params.redirect_uri }), errors.invalidGrant);
  await assertAuthenticationError(await send({ ...params, code: '' }, { code: params.code }), errors.blankQueryCode);
  await assertAuthenticationError(await send(params, { code: '' }), errors.invalidGrant);
  await assertAuthenticationError(await send({ ...params, redirect_uri: '' }, { redirect_uri: params.redirect_uri }), errors.missingRedirect);
  assert.deepEqual(await assertResponse(await send(params, { grant_type: params.grant_type }), {
    ...errors.unsupportedGrant, headers: errors.headers, body: { error: 'string' },
  }), { error: errors.unsupportedGrant.error });

  const { code } = await authorize(harness, 'sop3');
  const form = await harness.send(originUrl, {
    method: 'POST', body: new URLSearchParams({ ...params, code, client_id: auth.clientId, client_secret: auth.clientSecret }),
  });
  await assertResponse(form, staging.authenticationToken);
});

test('token exchange rejects parameters repeated within the same source before authenticating the client', async () => {
  const harness = setup();
  const path = staging.authenticationToken.request.path;
  const query = new URLSearchParams({ grant_type: 'authorization_code', code: '', redirect_uri: auth.redirectUri });
  const otherKey = 'synthetic-extra';
  const cases: [URLSearchParams, URLSearchParams?][] = [
    [new URLSearchParams([...query, ['code', 'synthetic-unissued-code']])],
    [new URLSearchParams([...query, ['redirect_uri', auth.redirectUri]])],
    [new URLSearchParams([...query, [otherKey, 'one'], [otherKey, 'two']])],
    [query, new URLSearchParams([['code', 'synthetic-unissued-code'], ['code', 'synthetic-unissued-code']])],
    [query, new URLSearchParams([['redirect_uri', auth.redirectUri], ['redirect_uri', auth.redirectUri]])],
  ];
  for (const [parameters, body] of cases) {
    const response = await harness.send(`${path}?${parameters}`, { method: 'POST', ...(body && { body }) });
    const fields = await assertAuthenticationError(response, {
      status: 400, error: 'invalid_request', description: 'Invalid request with repeated parameters.',
    });
    assert.deepEqual(Object.keys(fields), staging.authenticationToken.errorFieldOrder);
  }
});

test('UserInfo distinguishes missing, malformed, and unissued bearer credentials', async () => {
  const harness = setup();
  const errors = staging.authenticationErrors;
  const target = staging.residentSop3UserInfo.request.path;
  const send = (authorization: string) => harness.send(target, { headers: { Authorization: authorization } });
  for (const [authorization, status] of [['', 401], ['Basic fixture', 401], ['Bearer', 400], ['Bearer token extra', 400]] as const) {
    await assertResponse(await send(authorization), { status, headers: errors.headers });
  }
  await assertAuthenticationError(await send('bearer synthetic-unissued-token'), errors.lowercaseBearer);
  await assertAuthenticationError(await send('Bearer synthetic-unissued-token'), errors.invalidToken);
});

test('token and UserInfo endpoints apply the staging authorization checks across HTTP methods', async () => {
  const harness = setup();
  const errors = staging.authenticationErrors;
  const exchange = new URL(staging.authenticationToken.request.path, origin);
  for (const method of ['GET', 'OPTIONS']) {
    const empty = await harness.send(exchange, { method });
    assert.deepEqual(await assertResponse(empty, { ...errors.unsupportedGrant, headers: errors.headers, body: { error: 'string' } }),
      { error: errors.unsupportedGrant.error });
  }
  exchange.search = String(new URLSearchParams({ grant_type: 'authorization_code', code: 'synthetic-unissued-code', redirect_uri: auth.redirectUri }));
  const authorization = 'Basic ' + Buffer.from(`${auth.clientId}:${auth.clientSecret}`).toString('base64');
  for (const method of ['GET', 'OPTIONS']) {
    await assertAuthenticationError(await harness.send(exchange, { method, headers: { Authorization: authorization } }), errors.invalidGrant);
  }
  const userInfo = staging.residentSop3UserInfo.request.path;
  const headers = { Authorization: 'Bearer synthetic-unissued-token' };
  for (const method of ['POST', 'PUT', 'OPTIONS']) {
    await assertAuthenticationError(await harness.send(userInfo, { method, headers }), errors.invalidToken);
  }
  await assertResponse(await harness.send(userInfo, { method: 'HEAD', headers }), { status: 401, headers: errors.headers });
});

test('synthetic UserInfo follows the profile schemas and scope-dependent field names', async () => {
  const harness = setup();
  const scopeSet = item(staging.residentSop3UserInfo.scopeSets, 1);
  const [general, profileType, unifiedId] = [item(scopeSet, 0), item(scopeSet, 1), item(scopeSet, 2)];
  async function profile(persona: string, ...scopes: string[]) {
    const { code } = await authorize(harness, persona, [general, ...scopes]);
    return harness.client.exchange(code);
  }
  const baseClaims = ['email', 'firstnameEN', 'lastnameEN', 'mobile', 'sub', 'userType', 'uuid'];
  const arabicNames = ['firstnameAR', 'lastnameAR'];
  const verifiedNames = ['fullnameAR', 'fullnameEN', 'nationalityAR', 'nationalityEN'];

  const basic = await profile('sop1');
  assert.equal(basic.userType, 'SOP1');
  assert.ok(basic.firstnameEN && basic.lastnameEN);

  const basicVisitor = await profile('visitor-sop1', profileType, unifiedId);
  assert.equal(basicVisitor.userType, 'SOP1');
  assert.ok(basicVisitor.firstnameAR && basicVisitor.lastnameAR);

  const advanced = await profile('sop2');
  assert.equal(advanced.userType, 'SOP2');
  assert.match(advanced.uuid, uuid);
  assert.equal(advanced.sub, `UAEPASS/${advanced.uuid}`);

  const visitor = await profile('visitor-sop3');
  assert.equal(visitor.userType, 'SOP3');
  assert.notEqual(visitor.sub, visitor.uuid);
  for (const [result, keys] of [
    [basic, baseClaims],
    [basicVisitor, [...baseClaims, ...arabicNames]],
    [advanced, [...baseClaims, ...arabicNames, ...verifiedNames, 'gender', 'idn']],
    [visitor, [...baseClaims, ...arabicNames, ...verifiedNames]],
  ] as const) {
    assert.deepEqual(Object.keys(result).sort(), [...keys].sort());
    assert.ok(Object.values(result).every(value => typeof value === 'string'));
  }
  assert.deepEqual(await profile('visitor-sop3', profileType), { ...visitor, profileType: '2' });
  const withUnifiedId = await profile('visitor-sop3', unifiedId);
  assert.match(withUnifiedId.unifiedID ?? '', /^\d+$/);
  assert.deepEqual(withUnifiedId, { ...visitor, unifiedID: withUnifiedId.unifiedID });
  assert.deepEqual(await profile('visitor-sop3', profileType, unifiedId), { ...withUnifiedId, profileType: '2' });
});
