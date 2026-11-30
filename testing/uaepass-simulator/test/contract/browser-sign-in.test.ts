import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { browserPollingScript } from '../../src/auth/scripts.js';
import { providerOrigin as origin } from '../../src/index.js';
import { approvedResumeLifetimeMs } from '../../src/protocol/auth.js';
import { openSigningReview } from '../support/signing-review.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../support/browser-auth.js';
import { appOrigin, auth, uuid, setup, assertExpiredAuthorizationResume, assertPassiveRequestCookies, assertResponse, exchangeAt, openLogin, redirectTo, submitAuthentication, signingBrowser, authorize } from '../support/contract.js';
import { staging, personas } from '../support/fixtures.js';

// Browser sign-in: account form, phone approval and decline, cancellation, timeouts, session reuse, and logout.

const readOnlyIdentityHeaders = { 'cache-control': null, pragma: null, expires: null, allow: null };
type QueryEntries = [string, string][];

async function assertPollingError(response: Response, error: string) {
  const { status, headers } = staging.browserAuthentication.transactionStatus;
  const body = await assertResponse(response, {
    status, headers: { ...headers, ...readOnlyIdentityHeaders, 'set-cookie': null }, body: { code: 'string', desc: { Error: 'string' } },
  });
  assert.deepEqual(body, { code: '-1', desc: { Error: error } });
}

test('browser sign-in uses the account retry for observed URL-encoded media variants', async () => {
  const harness = setup();
  const { commonAuth, rejectedIdentifier } = staging.browserAuthentication;
  const { html, login } = await openLogin(harness, harness.client.authorize('form-encoding'));
  const username = 'synthetic-browser-encoding@example.invalid';
  const body = new URLSearchParams(browserSignInFields(html, username));

  for (const type of commonAuth.loginFormMedia) {
    const response = await harness.send(new URL(commonAuth.path, login), {
      method: 'POST', headers: { 'Content-Type': type, Referer: login.href }, body,
    });
    const retry = redirectTo(response, rejectedIdentifier, login.origin);
    assert.deepEqual([...retry.searchParams], [
      ...login.searchParams, ['retry', rejectedIdentifier.retry], ['identifier', username],
    ], type);
    assert.match(response.headers.get('Set-Cookie') ?? '', /^idn=; Max-Age=0;/, type);
    assert.equal(response.headers.get('Cache-Control'), null, type);
    assert.equal(response.headers.get('Content-Type'), null, type);
    assert.equal(await response.text(), '', type);
  }
});

test('browser sign-in distinguishes a missing username from blank and repeated values', async () => {
  const contract = staging.browserAuthentication;
  const { commonAuth, rejectedIdentifier } = contract;
  const { missingUsername, rememberMe } = commonAuth;
  const synthetic = 'synthetic-browser-encoding@example.invalid';

  for (const locale of ['en', 'ar'] as const) {
    const harness = setup();
    const start = harness.client.authorize('synthetic-incomplete-form');
    start.searchParams.set('ui_locales', locale);
    const { html, login, request } = await openLogin(harness, start);
    const form = () => new URLSearchParams(browserSignInFields(html, synthetic));
    const post = (body: URLSearchParams) => harness.send(new URL(commonAuth.path, login), {
      method: 'POST', headers: { Referer: login.href }, body,
    });

    const missing = form();
    missing.delete('username');
    const response = await post(missing);
    const retry = redirectTo(response, missingUsername, login.origin);
    assert.deepEqual([...retry.searchParams.keys()], missingUsername.queryOrder);
    assert.equal(retry.searchParams.get('authFlowId'), request);
    assert.equal(retry.searchParams.get('sp'), login.searchParams.get('sp'));
    assert.equal(retry.searchParams.get('tenantDomain'), login.searchParams.get('tenantDomain'));
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    const landing = await harness.send(retry);
    assert.equal(landing.status, 200);
    assert.equal(landing.headers.get('Content-Type'), missingUsername.landingType);
    assert.ok((await landing.text()).includes(`<html lang="${missingUsername.landingLanguage}"`));

    async function assertIdentifierRetry(fields: URLSearchParams, identifier: string) {
      const rejected = await post(fields);
      const account = redirectTo(rejected, rejectedIdentifier, login.origin);
      assert.deepEqual([...account.searchParams], [...login.searchParams, ['retry', 'true'], ['identifier', identifier]]);
      assert.match(rejected.headers.get('Set-Cookie') ?? '', /^idn=; Max-Age=0;/);
      assert.equal(rejected.headers.get('Cache-Control'), null);
      assert.equal(await rejected.text(), '');
      return account;
    }

    const corrected = await assertIdentifierRetry(form(), synthetic);
    const correctedPage = await harness.send(corrected);
    assert.equal(correctedPage.status, 200);
    assert.ok((await correctedPage.text()).includes(rejectedIdentifier.errorCopy[locale]));

    if (locale === 'en') {
      for (const [submitted, expected] of [
        [[''], ''], [[' '], ''], [['', synthetic], ''],
        [[synthetic, ''], synthetic], [[synthetic, 'other-synthetic-form@example.invalid'], synthetic],
      ] as const) {
        const fields = form();
        fields.delete('username');
        for (const value of submitted) fields.append('username', value);
        await assertIdentifierRetry(fields, expected);
      }
      for (const submitted of [[''], ['0'], [rememberMe.value, '0']]) {
        const fields = form();
        for (const value of submitted) fields.append(rememberMe.field, value);
        await assertIdentifierRetry(fields, synthetic);
      }
      const extra = form();
      extra.append('synthetic_theme', 'test');
      await assertIdentifierRetry(extra, synthetic);

      for (const value of rememberMe.alternateValuesReachingApproval) {
        const fresh = await openLogin(harness, harness.client.authorize('synthetic-remember-variant'));
        const selected = await submitAuthentication(harness, {
          ...browserSignInFields(fresh.html, 'sop3'), [rememberMe.field]: value,
        });
        const waiting = redirectTo(selected, contract.waiting, fresh.login.origin);
        const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
        const canceled = await submitBrowserDecision(signingBrowser(harness), routes, 'cancel');
        const callback = redirectTo(canceled, contract.browserCancellation, appOrigin);
        assert.equal(callback.searchParams.get('error'), contract.browserCancellation.error);
        assert.equal(callback.searchParams.has('code'), false);
      }
    }
  }
});

test('localized account retry echoes rejected identifiers as observed for each charset', async () => {
  const harness = setup();
  const { commonAuth, rejectedIdentifier } = staging.browserAuthentication;
  const { utf8Media, otherCharsetMedia, arabic, accented, plus, padded } = rejectedIdentifier.identifierEcho;
  const authorizeUrl = harness.client.authorize('localized-form-encoding');
  authorizeUrl.searchParams.set('ui_locales', 'ar');
  const { html, login } = await openLogin(harness, authorizeUrl);

  async function retryIdentifier(form: URLSearchParams | string, type: string) {
    const response = await harness.send(new URL(commonAuth.path, login), {
      method: 'POST', headers: { 'Content-Type': type }, body: form,
    });
    const retry = redirectTo(response, rejectedIdentifier, login.origin);
    assert.equal(retry.searchParams.get('retry'), rejectedIdentifier.retry);
    assert.equal(retry.searchParams.get('sessionDataKey'), login.searchParams.get('sessionDataKey'));
    assert.match(response.headers.get('Set-Cookie') ?? '', /^idn=; Max-Age=0;/);
    assert.equal(await response.text(), '');
    return {
      value: retry.searchParams.get('identifier'),
      raw: /[?&]identifier=([^&]*)/.exec(retry.search)?.[1],
    };
  }

  const form = (username: string) => new URLSearchParams(browserSignInFields(html, username));
  for (const type of utf8Media) {
    assert.deepEqual(await retryIdentifier(form(arabic.submitted), type),
      { value: arabic.utf8Echo, raw: arabic.rawUtf8Echo }, type);
  }
  for (const type of otherCharsetMedia) {
    assert.deepEqual(await retryIdentifier(form(arabic.submitted), type),
      { value: arabic.submitted, raw: arabic.rawOtherEcho }, type);
  }

  const [defaultMedia] = utf8Media;
  assert.ok(defaultMedia);
  const latin1Media = 'application/x-www-form-urlencoded; charset=ISO-8859-1';
  const accentedForm = form(accented.submitted);
  assert.equal((await retryIdentifier(accentedForm, defaultMedia)).value, accented.utf8Echo);
  assert.equal((await retryIdentifier(accentedForm, 'application/x-www-form-urlencoded; charset=unknown-encoding')).value,
    accented.submitted);
  const latin1Body = accentedForm.toString().replace('%C3%A9', '%E9');
  for (const type of [defaultMedia, latin1Media]) {
    assert.equal((await retryIdentifier(latin1Body, type)).value, accented.utf8Echo);
  }
  assert.deepEqual(await retryIdentifier(form(plus.submitted), defaultMedia), { value: plus.echo, raw: plus.rawEcho });
  assert.equal((await retryIdentifier(form(padded.submitted), defaultMedia)).value, padded.echo);
});

test('missing browser form context preserves the observed raw referrer fields on retry', async () => {
  const harness = setup();
  const { path, missingFormContext: wire } = staging.browserAuthentication.commonAuth;
  const { html, login } = await openLogin(harness, harness.client.authorize('missing-form-context'));
  const fields = browserSignInFields(html, 'synthetic-browser-encoding@example.invalid');
  const encoded = new URLSearchParams(fields).toString();
  const multipart = new FormData();
  for (const [name, value] of Object.entries(fields)) multipart.append(name, value);
  const target = new URL(path, login);

  async function assertRetry(init: RequestInit, referrer: string | undefined, queryOrder: string[]) {
    const headers = new Headers(init.headers);
    if (referrer) headers.set('Referer', referrer);
    const response = await harness.send(target, { ...init, method: 'POST', headers });
    const retry = redirectTo(response, wire, login.origin);
    assert.deepEqual([...retry.searchParams.keys()], queryOrder);
    for (const [key, value] of Object.entries(wire.statusFields)) assert.equal(retry.searchParams.get(key), value);
    assert.match(retry.searchParams.get('crId') ?? '', uuid);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
    return retry;
  }

  const json = { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) };
  for (const init of [
    json,
    { headers: { 'Content-Type': 'text/plain' }, body: encoded },
    { body: multipart },
    { body: new TextEncoder().encode(encoded) },
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
  ]) {
    const retry = await assertRetry(init, login.href, wire.loginReferrerQueryOrder);
    assert.equal(retry.search.match(/[?&]sp=([^&]*)/)?.[1], wire.rawApplicationParameter);
    assert.equal(retry.searchParams.get('tenantDomain'), wire.tenantDomain);
  }

  const loginPath = login.origin + login.pathname;
  for (const referrer of [undefined, login.origin, loginPath + '?sp=&tenantDomain=']) {
    await assertRetry(json, referrer, wire.queryOrder);
  }
  const onlySp = await assertRetry(json, loginPath + '?sp=Synthetic%20App', ['status', 'statusMsg', 'sp', 'crId']);
  assert.equal(onlySp.searchParams.get('sp'), 'Synthetic%20App');
  const onlyTenant = await assertRetry(json, loginPath + '?tenantDomain=first.example',
    ['status', 'statusMsg', 'crId', 'tenantDomain']);
  assert.equal(onlyTenant.searchParams.get('tenantDomain'), 'first.example');
  const duplicate = await assertRetry(json, loginPath + '?sp=first&sp=second&tenantDomain=first.example&tenantDomain=second.example',
    wire.loginReferrerQueryOrder);
  assert.equal(duplicate.searchParams.get('sp'), 'first');
  assert.equal(duplicate.searchParams.get('tenantDomain'), 'first.example');
});

test('browser sign-in writes or clears Remember me cookies at the observed steps', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { html, login } = await openLogin(harness, harness.client.authorize('remembered-sign-in'));
  const { field, value, usernameCookie, idnCookie, approvalCookies } = contract.commonAuth.rememberMe;
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script);
  const loginContext = /data-login-context="([^"]+)"/.exec(html)?.[1];
  assert.ok(loginContext);

  const checkbox = { checked: true };
  const writes: string[] = [];
  let submit: (() => void) | undefined;
  const requests: string[] = [];
  const form = {
    dataset: { loginContext: loginContext.replaceAll('&amp;', '&') },
    elements: { namedItem: (name: string) => name === field ? checkbox : { value: 'sop3' } },
    addEventListener(name: string, listener: () => void) {
      assert.equal(name, 'submit');
      submit = listener;
    },
  };
  runInNewContext(script, {
    URL, location: login, Date: { now: () => 1 },
    fetch(url: URL, init: RequestInit) {
      requests.push(url.pathname);
      assert.deepEqual([...url.searchParams.keys()], contract.entryContext.queryOrder);
      assert.equal(url.searchParams.get('_'), '1');
      assert.deepEqual(Object.fromEntries(new Headers(init.headers)), contract.ajaxRequestHeaders);
      return Promise.resolve(Response.json({ status: 'success' }));
    },
    document: {
      querySelector: () => form,
      set cookie(cookie: string) { writes.push(cookie); },
    },
  });
  assert.deepEqual(requests, [contract.loginContext.path]);
  assert.ok(submit);
  submit();
  checkbox.checked = false;
  submit();
  const attrs = `Path=${usernameCookie.path}; SameSite=${usernameCookie.sameSite}`;
  assert.deepEqual(writes, [
    `${usernameCookie.name}=sop3; ${attrs}; Max-Age=${usernameCookie.maxAgeSeconds}; Secure`,
    `${usernameCookie.name}=; ${attrs}; Max-Age=0; Secure`,
  ]);

  const optOut = await openLogin(harness, harness.client.authorize('opt-out-of-remember-me'));
  for (const [remember, loginHtml] of [[true, html], [false, optOut.html]] as const) {
    const selected = await submitAuthentication(harness, {
      ...browserSignInFields(loginHtml, 'sop3'), ...(remember && { [field]: value }),
    });
    const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
    assert.equal(selected.headers.get('Set-Cookie'), null);
    const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
    const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
    const cookies = approved.headers.getSetCookie();
    const prefix = staging.passiveRequestCookie.prefix;
    const cookieNames = cookies.map(cookie => cookie.startsWith(prefix) ? `${prefix}*` : cookie.split('=', 1)[0]);
    assert.deepEqual(cookieNames, approvalCookies);
    assertPassiveRequestCookies(approved, routes.resumeFields.sessionDataKey);
    assert.match(cookies.at(-1) ?? '', /^commonAuthId=[^;]+; Path=\/; Secure; HttpOnly; SameSite=None$/);
    const maxAge = remember ? idnCookie.maxAgeSeconds : 0;
    const expires = remember ? new Date(harness.now() + maxAge * 1000).toUTCString() : idnCookie.expiredExpires;
    assert.equal(cookies[0], `${idnCookie.name}=${personas.sop3.profile.idn}; Max-Age=${maxAge}; Expires=${expires}; Secure; SameSite=${idnCookie.sameSite}`);
    const resume = redirectTo(approved, contract.resume, contract.entry.origin);
    const callback = await harness.send(resume);
    assert.ok(redirectTo(callback, contract.success, appOrigin).searchParams.has('code'));
    assert.ok(callback.headers.getSetCookie().every(cookie => !cookie.startsWith(idnCookie.name + '=')));
  }
});

test('the rendered browser waiting page keeps polling at the staging cadence after a phone decision', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { html } = await openLogin(harness, harness.client.authorize('poll-cadence'));
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const markup = await (await harness.send(waiting)).text();
  const routes = readBrowserWaiting(markup, waiting);
  const script = /<script>([\s\S]*?)<\/script>/.exec(markup)?.[1];
  assert.ok(script);
  const timeout = /data-timeout="(\d+)"/.exec(markup)?.[1];
  assert.equal(timeout, '300000');

  const timers: Array<{ callback: () => Promise<void>; delay: number }> = [];
  const calls: URL[] = [];
  const phoneReplies: number[] = [];
  let clock = 10_000;
  let submitted = 0;
  const cancelOnWeb = { value: '' };
  const approve = { name: 'decision', value: 'approve', formAction: routes.phone.href, disabled: false };
  const decline = { ...approve, value: 'decline' };
  let onSubmit: ((event: { submitter: typeof approve; preventDefault(): void }) => Promise<void>) | undefined;
  const form = {
    dataset: { context: routes.context.href, status: routes.status.href, timeout },
    addEventListener(_event: string, handler: NonNullable<typeof onSubmit>) { onSubmit = handler; },
    querySelectorAll: () => [approve, decline],
    elements: { namedItem: () => cancelOnWeb },
    submit() { submitted += 1; },
  };
  runInNewContext(script, {
    URL, URLSearchParams, window: { location: { href: waiting.href } },
    FormData: function PhoneFormData(_form: typeof form, button: typeof approve) {
      return Object.entries({ ...routes.resumeFields, [button.name]: button.value });
    },
    document: { getElementById: (id: string) => id === 'browser-resume' ? form : { addEventListener() {} } },
    Date: { now: () => clock },
    setTimeout(callback: () => Promise<void>, delay: number) { timers.push({ callback, delay }); },
    async fetch(url: URL | string, init: RequestInit) {
      assert.deepEqual(Object.fromEntries(new Headers(init.headers)), contract.ajaxRequestHeaders);
      if (init.method === 'POST') {
        assert.equal(url, routes.phone.href);
        const response = await harness.send(url, init);
        phoneReplies.push(response.status);
        assert.equal(response.headers.get('Location'), null);
        return response;
      }
      calls.push(new URL(url));
      return harness.send(url, init);
    },
  });

  const { firstPollDelayMs, pollIntervalMs, path } = contract.transactionStatus;
  assert.deepEqual(calls.map(url => url.pathname), [contract.loginContext.path]);
  assert.deepEqual([...calls[0]!.searchParams.keys()], contract.loginContext.queryOrder);
  assert.deepEqual(timers.map(timer => timer.delay), [firstPollDelayMs, 300_000]);
  const first = timers.shift();
  assert.ok(first);
  clock += first.delay;
  await first.callback();
  assert.equal(submitted, 0);
  assert.deepEqual(calls.map(url => url.pathname), [contract.loginContext.path, path]);
  assert.deepEqual([...calls[1]!.searchParams.keys()], ['trx', '_']);
  assert.equal(calls[1]!.searchParams.get('_'), String(clock));

  const repeat = timers[1];
  assert.equal(repeat?.delay, pollIntervalMs);
  assert.ok(repeat);
  assert.ok(onSubmit);
  let navigationPrevented = false;
  await onSubmit({ submitter: approve, preventDefault() { navigationPrevented = true; } });
  assert.equal(navigationPrevented, true);
  assert.deepEqual(phoneReplies, [204]);
  assert.equal(approve.disabled && decline.disabled, true);
  assert.equal(submitted, 0);
  assert.deepEqual(timers.map(timer => timer.delay), [300_000, pollIntervalMs]);
  assert.deepEqual(calls.map(url => url.pathname), [contract.loginContext.path, path]);

  clock += repeat.delay;
  await repeat.callback();
  assert.equal(calls[2]?.searchParams.get('_'), String(clock));
  assert.equal(submitted, 1);
  assert.equal(cancelOnWeb.value, '');
});

test('a browser timeout submits once even when an earlier poll returns a late approval', async () => {
  const contract = staging.browserAuthentication;
  const timers = new Map<number, () => Promise<void>>();
  const submitted: string[] = [];
  const cancelOnWeb = { value: '' };
  const form = {
    dataset: { context: contract.entryContext.path, status: contract.transactionStatus.path, timeout: '300000' },
    addEventListener() {},
    elements: { namedItem: () => cancelOnWeb },
    submit() { submitted.push(cancelOnWeb.value); },
  };
  let releasePoll: (response: Response) => void = () => assert.fail('The ordinary poll did not start.');
  const delayedPoll = new Promise<Response>(resolve => { releasePoll = resolve; });
  let polls = 0;
  runInNewContext(browserPollingScript, {
    URL, window: { location: { href: contract.entry.origin } },
    document: { getElementById: () => form },
    setTimeout(callback: () => Promise<void>, delay: number) { timers.set(delay, callback); },
    fetch(url: URL) {
      if (url.pathname === contract.entryContext.path) return Promise.resolve(Response.json({ status: 'success' }));
      polls++;
      return polls === 1 ? delayedPoll : Promise.resolve(Response.json(contract.transactionStatus.pending));
    },
  });
  const poll = timers.get(contract.transactionStatus.firstPollDelayMs);
  const timeout = timers.get(300_000);
  assert.ok(poll && timeout);
  const inFlight = poll();
  await timeout();
  releasePoll(Response.json(contract.transactionStatus.approved));
  await inFlight;
  assert.deepEqual(submitted, [contract.timeout.formFlag]);
  assert.equal(polls, 2);
});

test('login context acknowledges missing, blank, and unissued sign-in identifiers', async () => {
  const harness = setup();
  const { entry, loginContext } = staging.browserAuthentication;
  const syntheticSession = '00000000-0000-4000-8000-000000000971';
  const cases: QueryEntries[] = [
    [],
    [['sessionDataKey', '']],
    [['sessionDataKey', syntheticSession]],
    [['sessionDataKey', syntheticSession], ['sessionDataKey', 'synthetic-other'], ['_', '1']],
  ];
  for (const query of cases) {
    const url = new URL(loginContext.path, entry.origin);
    url.search = String(new URLSearchParams(query));
    for (const method of ['GET', 'POST']) {
      const body = await assertResponse(await harness.send(url, { method }), {
        ...loginContext, headers: { ...loginContext.headers, ...readOnlyIdentityHeaders, 'set-cookie': null },
      });
      assert.deepEqual(body, { status: 'success' });
    }
  }
});

test('an issued login page and its context endpoint keep responding across the staging samples', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const start = harness.client.authorize('aged-login-context');
  start.searchParams.set('ui_locales', 'ar');
  const { login, request } = await openLogin(harness, start);
  const context = new URL(contract.loginContext.path, login.origin);
  context.search = new URLSearchParams({
    application: contract.entryContext.application, authenticators: contract.entryContext.authenticators,
    sessionDataKey: request, tenantDomain: 'carbon.super', _: '1',
  }).toString();
  let previousAge = 0;
  for (const age of contract.loginContext.issuedLoginAgesSeconds) {
    harness.advance((age - previousAge) * 1000);
    previousAge = age;
    const portal = await harness.send(login);
    assert.equal(portal.status, 200);
    assert.equal(portal.headers.get('Content-Type'), contract.login.contentType);
    const markup = await portal.text();
    assert.match(markup, /<html lang="ar" dir="rtl">/);
    assert.match(markup, /<form method="post" action="\/commonauth"/);
    for (const method of ['GET', 'POST']) {
      const result = await assertResponse(await harness.send(context, { method }), {
        ...contract.loginContext,
        headers: { ...contract.loginContext.headers, ...readOnlyIdentityHeaders, 'set-cookie': null },
      });
      assert.deepEqual(result, { status: 'success' });
    }
  }
});

test('stale browser login submissions go to the timed-out flow instead of restarting sign-in', async () => {
  const contract = staging.browserAuthentication;
  const identifier = 'nonexistent-synthetic-context@example.invalid';
  for (const [ages, expired] of [
    [contract.login.acceptedSubmissionAgesSeconds, false],
    [contract.login.expiredSubmissionAgesSeconds, true],
  ] as const) {
    for (const age of ages) {
      const harness = setup();
      const { request, html } = await openLogin(harness, harness.client.authorize('stale-form'));
      harness.advance(age * 1000);
      const form = browserSignInFields(html, identifier);
      const response = await submitAuthentication(harness, form);
      assert.equal(response.headers.get('Cache-Control'), null);
      if (expired) {
        const retry = redirectTo(response, contract.timeout, contract.entry.origin);
        assert.deepEqual([...retry.searchParams.keys()], contract.timeout.submittedBrowserTimeout.retryQueryOrder);
        assert.deepEqual(retry.searchParams.getAll('authFlowId'), [request, request]);
        assert.match(retry.searchParams.get('errorKey') ?? '', uuid);
        assert.equal(response.headers.get('Set-Cookie'), null);
        const page = await harness.send(retry);
        assert.equal(page.status, 200);
        assert.equal(page.headers.get('Content-Type'), contract.timeout.retryContentType);
        const validPersona = await submitAuthentication(harness, { ...form, username: 'sop3' });
        assert.equal(validPersona.headers.get('Location'), retry.href);
      } else {
        const retry = redirectTo(response, { status: 302, path: contract.login.path }, contract.entry.origin);
        assert.equal(retry.searchParams.get('sessionDataKey'), request);
        assert.equal(retry.searchParams.get('retry'), 'true');
        assert.equal(retry.searchParams.get('identifier'), identifier);
        assert.match(response.headers.get('Set-Cookie') ?? '', /^idn=; .*Max-Age=0/);
      }
    }
  }
});

test('email, mobile and Emirates ID aliases resolve to the same approved persona', async () => {
  const harness = setup();
  const { email, mobile, idn, sub } = personas.sop3.profile;
  const baseline = await authorize(harness, 'sop3');
  const expected = await harness.client.exchange(baseline.code);
  assert.equal(expected.sub, sub);
  for (const identifier of [email, email.toUpperCase(), mobile, mobile.replace(/^971/, '0'), idn]) {
    const { code } = await authorize(harness, identifier);
    assert.deepEqual(await harness.client.exchange(code), expected);
  }
});

test('alternate international mobile and dashed Emirates ID formats return to the original login form', async () => {
  const harness = setup();
  const { rejectedIdentifier } = staging.browserAuthentication;
  const { mobile, idn } = personas.sop3.profile;
  const dashedId = [idn.slice(0, 3), idn.slice(3, 7), idn.slice(7, 14), idn.slice(14)].join('-');
  for (const [identifier, echoed] of [
    ['+' + mobile, ' ' + mobile], ['00' + mobile, '00' + mobile], [dashedId, dashedId],
  ] as const) {
    const { html, login } = await openLogin(harness, harness.client.authorize('identifier-format-retry'));
    const response = await submitAuthentication(harness, browserSignInFields(html, identifier));
    const retry = redirectTo(response, rejectedIdentifier, login.origin);
    assert.deepEqual([...retry.searchParams], [...login.searchParams, ['retry', rejectedIdentifier.retry], ['identifier', echoed]]);
    assert.match(response.headers.get('Set-Cookie') ?? '', /^idn=; Max-Age=0;/);
    assert.equal(retry.searchParams.has('code'), false);
    assert.equal(retry.searchParams.has('trx'), false);
    assert.equal(await response.text(), '');
  }
});

test('identity polling distinguishes missing, blank and unknown transaction IDs', async () => {
  const harness = setup();
  const { entry, transactionStatus } = staging.browserAuthentication;
  const cases: [QueryEntries, string][] = [
    [[], 'Invalid input: trxId is Null'],
    [[['trxId', 'synthetic-other']], 'Invalid input: trxId is Null'],
    [[['trx', ''], ['_', '1']], 'java.lang.Exception: TrxId cannot be null'],
    [[['trx', 'synthetic-first'], ['trx', 'synthetic-second']], 'No record found for trxId synthetic-first'],
    [[['trx', 'synthetic-other'], ['_', '1']], 'No record found for trxId synthetic-other'],
  ];
  for (const [query, description] of cases) {
    const url = new URL(transactionStatus.path, entry.origin);
    url.search = String(new URLSearchParams(query));
    await assertPollingError(await harness.send(url), description);
  }
});

test('browser cancellation matches the staging callback and cannot issue a code', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { request, html } = await openLogin(harness, harness.client.authorize('test-state'));
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  assert.equal(selected.status, 302);
  const waiting = new URL(selected.headers.get('location')!);
  const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
  const { transactionStatus } = contract;
  const pending = await assertResponse(await harness.send(routes.status), transactionStatus);
  assert.deepEqual(pending, { ...transactionStatus.pending, desc: transactionStatus.successDescription });
  assert.equal(routes.cancelFields.cancelOnWeb, contract.browserCancellation.formFlag);
  const canceled = await submitBrowserDecision(signingBrowser(harness), routes, 'cancel');
  const callback = redirectTo(canceled, contract.browserCancellation, appOrigin);
  assert.equal(callback.origin + callback.pathname, auth.redirectUri);
  assert.equal(callback.searchParams.get('error'), contract.browserCancellation.error);
  assert.equal(callback.searchParams.get('state'), 'test-state');
  assert.deepEqual([...callback.searchParams.keys()], contract.browserCancellation.queryOrder);
  assert.equal(canceled.headers.get('set-cookie'), null);
  assert.equal(canceled.headers.get('Cache-Control'), null);
  const resume = new URL(contract.resume.path, contract.entry.origin);
  resume.searchParams.set('sessionDataKey', request);
  const invalidContext = redirectTo(await harness.send(resume), contract.authorizationErrors.oauthError, contract.entry.origin);
  assert.equal(invalidContext.searchParams.get('oauthErrorCode'), 'invalid_request');

  const trx = routes.status.searchParams.get('trx');
  assert.ok(trx);
  const unknown = 'synthetic-unissued';
  const queryVariants: QueryEntries[] = [
    [['trx', trx]], [['trx', trx], ['_', '']], [['trx', trx], ['_', '1'], ['_', '2']],
    [['trx', trx], ['trx', unknown]], [['trx', trx], ['ui_locales', 'ar']],
  ];
  const statusRequest = (query: QueryEntries) => {
    const url = new URL(routes.status);
    url.search = new URLSearchParams(query).toString();
    return harness.send(url);
  };
  for (const query of queryVariants) {
    const terminal = await assertResponse(await statusRequest(query), {
      ...transactionStatus, headers: { ...transactionStatus.headers, ...readOnlyIdentityHeaders, 'set-cookie': null },
    });
    assert.deepEqual(Object.keys(terminal), ['code', 'isConfirmed', 'desc']);
    assert.deepEqual(Object.keys(terminal.desc), ['ar', 'en']);
    assert.deepEqual(terminal, { ...transactionStatus.canceled, desc: transactionStatus.successDescription });
  }
  await assertPollingError(await statusRequest([['trx', unknown], ['trx', trx]]), 'No record found for trxId ' + unknown);

  const retentionSeconds = 60 * 60;
  let lastSample = 0;
  for (const elapsedSeconds of transactionStatus.canceledSamplesSeconds.filter(age => age < retentionSeconds)) {
    harness.advance((elapsedSeconds - lastSample) * 1000);
    const terminal = await assertResponse(await harness.send(routes.status), transactionStatus);
    assert.deepEqual(terminal, { ...transactionStatus.canceled, desc: transactionStatus.successDescription });
    lastSample = elapsedSeconds;
  }
  harness.advance((retentionSeconds - lastSample) * 1000 - 1);
  const retained = await assertResponse(await harness.send(routes.status), transactionStatus);
  assert.deepEqual(retained, { ...transactionStatus.canceled, desc: transactionStatus.successDescription });
  harness.advance(1);
  await assertPollingError(await harness.send(routes.status), 'No record found for trxId ' + trx);
});

test('browser cancellation and phone decline distinguish omitted state from explicit empty state', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { withoutState } = contract.browserCancellation;
  for (const [state, mode, decision, responseType] of [
    [undefined, undefined, 'cancel'], [undefined, 'fragment', 'cancel'], [undefined, 'form_post', 'cancel'],
    [undefined, undefined, 'decline'], [undefined, 'form_post', 'decline'], ['', undefined, 'cancel'],
    [undefined, 'query', 'cancel', 'code id_token'], [undefined, 'fragment', 'cancel', 'code id_token'],
    [undefined, 'form_post', 'cancel', 'code id_token'], [undefined, 'query', 'decline', 'code id_token'],
    [undefined, 'query', 'cancel', 'code token'],
  ] as const) {
    const start = harness.client.authorize('state');
    if (state === undefined) start.searchParams.delete('state');
    else start.searchParams.set('state', state);
    if (mode) start.searchParams.set('response_mode', mode);
    if (responseType) {
      start.searchParams.set('response_type', responseType);
      start.searchParams.set('scope', 'openid ' + start.searchParams.get('scope'));
      start.searchParams.set('nonce', 'synthetic-hybrid-cancel-nonce');
    }
    start.searchParams.set('ui_locales', 'ar');
    const entry = redirectTo(await harness.send(start), contract.entry, contract.entry.origin);
    const login = redirectTo(await harness.send(entry), { status: contract.login.status, path: contract.login.path }, entry.origin);
    const request = login.searchParams.get('sessionDataKey');
    assert.ok(request);
    const html = await (await harness.send(login)).text();
    const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
    const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
    const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
    const canceled = await submitBrowserDecision(signingBrowser(harness), routes, decision);
    assert.equal(canceled.headers.has('set-cookie'), false);
    assert.equal(canceled.headers.has('cache-control'), false);

    if (state === '') {
      const callback = redirectTo(canceled, contract.browserCancellation, appOrigin);
      assert.deepEqual([...callback.searchParams.keys()], contract.browserCancellation.queryOrder);
      assert.equal(callback.searchParams.get('state'), '');
      assert.equal(callback.searchParams.get('error'), contract.browserCancellation.error);
    } else {
      const expected = decision === 'decline' ? withoutState.phoneDecline : withoutState;
      const resume = redirectTo(canceled, contract.resume, contract.entry.origin);
      assert.equal(resume.searchParams.get('sessionDataKey'), request);
      const result = await harness.send(resume);
      assert.equal(result.headers.has('set-cookie'), false);
      assert.equal(result.headers.has('cache-control'), false);

      if (mode === 'form_post') {
        assert.equal(result.status, withoutState.form.status);
        for (const [header, value] of Object.entries(withoutState.form.headers)) assert.equal(result.headers.get(header), value);
        assert.equal(result.headers.get('Location'), null);
        const form = await result.text();
        assert.ok(form.includes(`method="post" action="${auth.redirectUri}"`));
        assert.deepEqual([...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
          .map(([, name, value]) => [name, value]), [
          ['error', expected.error], ['error_description', expected.description],
        ]);
      } else {
        const callback = redirectTo(result, { status: contract.browserCancellation.status }, appOrigin);
        assert.equal(callback.origin + callback.pathname, auth.redirectUri);
        assert.equal(responseType ? callback.search : callback.hash, '');
        const fields = responseType ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
        assert.deepEqual([...fields.keys()], expected.queryOrder);
        assert.deepEqual(Object.fromEntries(fields), {
          error_description: expected.description, error: expected.error,
          ...(decision === 'cancel' && { error_uri: auth.redirectUri }),
        });
      }
      if (decision === 'cancel' && mode === 'query' && responseType) {
        const wire = staging.identityAuthorizationResumeErrors;
        const replay = await harness.send(resume);
        const error = redirectTo(replay, { status: 302, path: '/authenticationendpoint/oauth2_error.do' }, resume.origin);
        assert.deepEqual([...error.searchParams.keys()], wire.replayedQueryOrder);
        assert.equal(error.searchParams.get('oauthErrorCode'), wire.clientOmitted.code);
        assert.equal(error.searchParams.get('oauthErrorMsg'), wire.clientOmitted.description);
        assert.match(error.searchParams.get('crId') ?? '', uuid);
        assert.equal(error.searchParams.get('application'), contract.entryContext.application);
        assert.deepEqual([...replay.headers.keys()], ['location']);
        assert.equal(await replay.text(), '');
      }
    }
    const status = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
    const terminal = decision === 'decline' ? contract.transactionStatus.declineCompleted : contract.transactionStatus.canceled;
    assert.deepEqual({ code: status.code, isConfirmed: status.isConfirmed }, terminal);
  }
});

test('opening the identity resume before phone approval leaves the browser sign-in pending', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const wire = staging.identityAuthorizationResumeErrors;
  const { request, html } = await openLogin(harness, harness.client.authorize('pending-browser-resume'));
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const wait = redirectTo(selected, contract.waiting, contract.entry.origin);
  const routes = readBrowserWaiting(await (await harness.send(wait)).text(), wait);
  const resume = new URL(contract.resume.path, contract.entry.origin);
  resume.searchParams.set('sessionDataKey', request);

  const early = await harness.send(resume);
  const invalid = redirectTo(early, contract.authorizationErrors.oauthError, resume.origin);
  assert.deepEqual([...invalid.searchParams.keys()], wire.queryOrder);
  assert.equal(invalid.searchParams.get('oauthErrorCode'), wire.clientOmitted.code);
  assert.equal(invalid.searchParams.get('oauthErrorMsg'), wire.clientOmitted.description);
  assert.deepEqual([...early.headers.keys()], ['location']);
  assert.equal(await early.text(), '');
  const pending = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.deepEqual({ code: pending.code, isConfirmed: pending.isConfirmed }, contract.transactionStatus.pending);

  const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
  assert.equal(approved.headers.get('Location'), resume.href);
  const callback = redirectTo(await harness.send(resume), contract.success, appOrigin);
  assert.equal(callback.searchParams.get('state'), 'pending-browser-resume');
  const code = callback.searchParams.get('code');
  assert.ok(code);
  assert.equal((await harness.client.exchange(code)).userType, 'SOP3');
});

test('refreshing the waiting page preserves the request and resubmitting the original login form returns cancellation', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const state = 'back-to-login';
  const { login, html, pageCookie } = await openLogin(harness, harness.client.authorize(state));
  const fields = browserSignInFields(html, 'sop3');
  const selected = await submitAuthentication(harness, fields);
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const first = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
  const headers = { Cookie: pageCookie };

  const refreshed = await harness.send(waiting, { headers });
  assert.equal(refreshed.status, 200);
  const routes = readBrowserWaiting(await refreshed.text(), waiting);
  assert.deepEqual(routes, first);
  const pending = { ...contract.transactionStatus.pending, desc: contract.transactionStatus.successDescription };
  assert.deepEqual(await assertResponse(await harness.send(routes.status), contract.transactionStatus), pending);

  const reopened = await harness.send(login, { headers });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.headers.get('Content-Type'), 'text/html;charset=UTF-8');
  assert.equal(reopened.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
  assert.equal(reopened.headers.get('Vary'), 'accept-encoding');
  const replacement = reopened.headers.get('Set-Cookie');
  assert.match(replacement ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  assert.notEqual(replacement?.split(';', 1)[0], pageCookie);
  const reopenedFields = browserSignInFields(await reopened.text(), 'sop3');
  assert.deepEqual(reopenedFields, fields);

  const resubmitted = await submitAuthentication(harness, reopenedFields);
  const canceled = redirectTo(resubmitted, { status: contract.browserCancellation.status }, appOrigin);
  assert.equal(canceled.origin + canceled.pathname, auth.redirectUri);
  assert.deepEqual([...canceled.searchParams.keys()], ['error', 'sp', 'crId', 'tenantDomain']);
  assert.equal(canceled.searchParams.get('error'), contract.browserCancellation.error);
  assert.deepEqual(await assertResponse(await harness.send(routes.status), contract.transactionStatus), pending);

  const decision = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
  const resume = redirectTo(decision, contract.resume, waiting.origin);
  const returned = redirectTo(await harness.send(resume), { status: 302 }, appOrigin);
  assert.deepEqual([...returned.searchParams], [
    ['error_description', 'Authentication required'], ['state', state], ['error', 'login_required'],
  ]);
});

test('a waiting form submitted before the phone decision closes sign-in without stopping transaction polling', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const wire = contract.browserCancellation.earlyResume;

  for (const [state, mode, responseType = 'code'] of [
    [undefined, undefined], ['early-browser-query', undefined], ['early-browser-form', 'form_post'],
    ['early-browser-fragment-request', 'fragment'],
    ['early-browser-hybrid-query', 'query', 'code id_token'],
    ['early-browser-hybrid-form', 'form_post', 'code id_token'],
    ['early-browser-code-token', 'query', 'code token'],
    ['early-browser-code-both-tokens', 'form_post', 'code id_token token'],
  ] as const) {
    const hybrid = responseType !== 'code';
    const start = harness.client.authorize(state ?? 'unused-state');
    if (state === undefined) start.searchParams.delete('state');
    if (mode) start.searchParams.set('response_mode', mode);
    if (hybrid) {
      start.searchParams.set('response_type', responseType);
      start.searchParams.set('nonce', 'synthetic-late-hybrid-nonce');
    }
    start.searchParams.set('scope', 'openid ' + start.searchParams.get('scope'));
    const entry = redirectTo(await harness.send(start), contract.entry, contract.entry.origin);
    const login = redirectTo(await harness.send(entry), { status: contract.login.status, path: contract.login.path }, entry.origin);
    const request = login.searchParams.get('sessionDataKey');
    assert.ok(request);
    const fields = browserSignInFields(await (await harness.send(login)).text(), 'sop3');
    const selected = await submitAuthentication(harness, fields);
    const wait = redirectTo(selected, contract.waiting, contract.entry.origin);
    const routes = readBrowserWaiting(await (await harness.send(wait)).text(), wait);
    const early = await submitAuthentication(harness, routes.resumeFields);
    assert.equal(early.headers.get('Content-Type'), null);
    assert.equal(early.headers.get('Cache-Control'), null);
    assert.equal(await early.text(), '');

    if (state === undefined) {
      assertPassiveRequestCookies(early, request);
      assert.equal(early.headers.getSetCookie().length, 2);
      const resume = redirectTo(early, contract.resume, wait.origin);
      const callback = redirectTo(await harness.send(resume), { status: 302 }, appOrigin);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.deepEqual([...callback.searchParams.keys()], wire.queryWithoutState);
      assert.equal(callback.searchParams.get('error'), wire.error);
      assert.equal(callback.searchParams.get('error_description'), wire.description);
    } else {
      const callback = redirectTo(early, contract.browserCancellation, appOrigin);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.deepEqual([...callback.searchParams.keys()], contract.browserCancellation.queryOrder);
      assert.equal(callback.searchParams.get('state'), state);
      assert.equal(callback.searchParams.get('error'), contract.browserCancellation.error);
      assert.deepEqual(early.headers.getSetCookie(), []);
    }

    const pending = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
    assert.deepEqual({ code: pending.code, isConfirmed: pending.isConfirmed }, contract.transactionStatus.pending);
    if (state === undefined) continue;

    const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
    assertPassiveRequestCookies(approved, request);
    assert.equal(approved.headers.getSetCookie().length, 2);
    const resume = redirectTo(approved, contract.resume, wait.origin);
    const result = await harness.send(resume);
    assert.equal(result.headers.get('Cache-Control'), null);
    assert.deepEqual(result.headers.getSetCookie(), []);
    let callbackFields: URLSearchParams;
    if (mode === 'form_post') {
      const { form } = contract.browserCancellation.withoutState;
      assert.equal(result.status, form.status);
      for (const [header, value] of Object.entries(form.headers)) assert.equal(result.headers.get(header), value);
      assert.equal(result.headers.get('Location'), null);
      const markup = await result.text();
      assert.ok(markup.includes(`method="post" action="${auth.redirectUri}"`));
      callbackFields = new URLSearchParams([...markup.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
        .map(([, name, value]): [string, string] => [name!, value!]));
      assert.deepEqual([...callbackFields.keys()], wire.formWithState);
    } else {
      assert.deepEqual([...result.headers.keys()], ['location']);
      assert.equal(await result.text(), '');
      const callback = redirectTo(result, { status: 302 }, appOrigin);
      assert.equal(callback.origin + callback.pathname, auth.redirectUri);
      assert.equal(hybrid ? callback.search : callback.hash, '');
      callbackFields = hybrid ? new URLSearchParams(callback.hash.slice(1)) : callback.searchParams;
      assert.deepEqual([...callbackFields.keys()], wire.redirectWithState);
    }
    assert.equal(callbackFields.get('error'), wire.error);
    assert.equal(callbackFields.get('error_description'), wire.description);
    assert.equal(callbackFields.get('state'), state);
    const recorded = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
    assert.deepEqual({ code: recorded.code, isConfirmed: recorded.isConfirmed }, contract.transactionStatus.approved);
  }
});

test('revisiting an approved browser resume returns the provider error and preserves the session and token', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const wire = staging.identityAuthorizationResumeErrors;
  const scopes = ['openid', 'urn:uae:digitalid:profile:general'];
  const { code, cookie, resume } = await authorize(harness, 'sop3', scopes);
  const expectedProfile = await harness.client.exchange(code);
  const { access_token } = await exchangeAt(harness, 0).response.json() as { access_token: string };

  for (const [method, activeSession, withClient] of [
    ['GET', true, false], ['GET', true, true], ['HEAD', true, false], ['POST', true, false], ['GET', false, false],
  ] as const) {
    const target = new URL(resume);
    if (withClient) target.searchParams.set('client_id', auth.clientId);
    const body = method === 'POST' ? new URLSearchParams(target.searchParams) : undefined;
    if (body) target.search = '';
    const response = await harness.send(target, { method, ...(body && { body }), ...(activeSession && { headers: { Cookie: cookie } }) });
    const error = redirectTo(response, { status: 302, path: contract.authorizationErrors.oauthError.path }, resume.origin);
    assert.deepEqual([...error.searchParams.keys()], wire.replayedQueryOrder);
    assert.equal(error.searchParams.get('oauthErrorCode'), wire.clientOmitted.code);
    assert.equal(error.searchParams.get('oauthErrorMsg'), wire.clientOmitted.description);
    assert.equal(error.searchParams.get('application'), contract.entryContext.application);
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    assert.deepEqual([...response.headers.keys()], ['location']);
    assert.equal(await response.text(), '');
  }

  const userInfo = await harness.send(origin + '/idshub/userinfo', { headers: { Authorization: `Bearer ${access_token}` } });
  assert.equal(userInfo.status, 200);
  assert.deepEqual(await userInfo.json(), expectedProfile);
  const next = harness.client.authorize('after-resume-replay');
  next.searchParams.set('scope', scopes.join(' '));
  next.searchParams.set('prompt', 'none');
  const entry = redirectTo(await harness.send(next), contract.entry, resume.origin);
  const callback = redirectTo(await harness.send(entry, { headers: { Cookie: cookie } }), contract.openIdSuccess, appOrigin);
  assert.equal(callback.searchParams.get('state'), 'after-resume-replay');
  assert.ok(callback.searchParams.get('code'));
  assert.notEqual(callback.searchParams.get('code'), code);
});

test('a consumed authorization resume returns the expired-context error after its metadata expires', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const wire = staging.identityAuthorizationResumeErrors;
  const { resume } = await authorize(harness, 'sop3');
  const request = resume.searchParams.get('sessionDataKey');
  assert.ok(request);
  const replay = redirectTo(await harness.send(resume), { status: 302, path: contract.authorizationErrors.oauthError.path }, resume.origin);
  assert.deepEqual([...replay.searchParams.keys()], wire.replayedQueryOrder);
  assert.equal(replay.searchParams.get('application'), contract.entryContext.application);

  harness.advance(approvedResumeLifetimeMs + 1);
  await assertExpiredAuthorizationResume(harness, request);
});

test('the original browser context and completed transaction remain readable after token exchange until the retention cutoff', async () => {
  const harness = setup();
  const { code, cookie, login, waiting, statusUrl, contextUrl } = await authorize(harness, 'sop3');
  const { loginContext, transactionStatus, pagesAfterExchange } = staging.browserAuthentication;
  const profile = await harness.client.exchange(code);
  assert.equal(profile.userType, 'SOP3');

  const transaction = waiting.searchParams.get('trx');
  assert.ok(transaction);
  for (const [url, status, hasLoginForm] of [
    [login, pagesAfterExchange.loginStatus, true], [waiting, pagesAfterExchange.waitingStatus, false],
  ] as const) {
    const page = await harness.send(url, { headers: { Cookie: cookie } });
    assert.equal(page.status, status);
    for (const [name, value] of Object.entries(pagesAfterExchange.headers)) assert.equal(page.headers.get(name), value);
    assert.match(page.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
    const markup = await page.text();
    assert.equal(markup.includes('basicPasswordForm-submitButton'), hasLoginForm);
    assert.doesNotMatch(markup, /name="cancelOnWeb"/);
    assert.equal(markup.includes(transaction), false);
  }

  const context = await assertResponse(await harness.send(contextUrl), {
    ...loginContext, headers: { ...loginContext.headers, ...readOnlyIdentityHeaders, 'set-cookie': null, vary: null },
  });
  assert.deepEqual(context, { status: 'success' });

  const retentionSeconds = 60 * 60;
  let previous = 0;
  for (const age of transactionStatus.completedSamplesSeconds.filter(age => age < retentionSeconds)) {
    harness.advance((age - previous) * 1000);
    const status = await assertResponse(await harness.send(statusUrl), {
      ...transactionStatus, headers: { ...transactionStatus.headers, ...readOnlyIdentityHeaders, 'set-cookie': null, vary: null },
    });
    assert.deepEqual(status, { ...transactionStatus.completed, desc: transactionStatus.successDescription });
    previous = age;
  }
  harness.advance((retentionSeconds - previous) * 1000 - 1);
  const retained = await assertResponse(await harness.send(statusUrl), transactionStatus);
  assert.deepEqual(retained, { ...transactionStatus.completed, desc: transactionStatus.successDescription });
  harness.advance(1);
  await assertPollingError(await harness.send(statusUrl), 'No record found for trxId ' + statusUrl.searchParams.get('trx'));
});

for (const [locale, kind, username] of [
  ['en', 'unregistered persona', 'unregistered'], ['en', 'malformed identifier', 'not an account'],
  ['ar', 'malformed identifier', 'not an account'], ['ar', 'unknown email', 'synthetic-unknown@example.invalid'],
] as const) {
  test(`a rejected ${locale} browser ${kind} can be corrected within the same authorization`, async () => {
    const harness = setup();
    const contract = staging.browserAuthentication;
    const rejection = contract.rejectedIdentifier;
    const start = harness.client.authorize('identifier-retry-state');
    start.searchParams.set('ui_locales', locale);
    const { request, html, login } = await openLogin(harness, start);
    const attempt = browserSignInFields(html, username);
    const response = await submitAuthentication(harness, attempt);
    const queryFields = [...contract.login.queryFields, ...rejection.additionalQueryFields].sort();
    const retry = redirectTo(response, { ...rejection, queryFields }, contract.entry.origin);
    assert.equal(retry.searchParams.get('retry'), rejection.retry);
    assert.equal(retry.searchParams.get('identifier'), username);
    assert.deepEqual([...retry.searchParams.keys()], [...login.searchParams.keys(), 'retry', 'identifier']);
    assert.equal(retry.searchParams.get('state'), 'identifier-retry-state');
    assert.equal(retry.searchParams.get('sessionDataKey'), request);
    assert.match(response.headers.get('Set-Cookie') ?? '', /^idn=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Secure; SameSite=Strict$/);
    assert.equal(response.headers.get('Cache-Control'), null);

    const retryResponse = await harness.send(retry);
    assert.equal(retryResponse.status, 200);
    assert.equal(retryResponse.headers.get('content-type'), rejection.contentType);
    const retryHtml = await retryResponse.text();
    assert.ok(retryHtml.includes(`<option value="unregistered" selected>`));
    assert.ok(retryHtml.includes(`role="alert">${rejection.errorCopy[locale]}`));
    const remember = contract.commonAuth.rememberMe;
    assert.ok(retryHtml.includes(`name="${remember.field}" value="${remember.value}"${rejection.rememberMeCheckedOnRetry ? ' checked' : ''}`));
    const corrected = browserSignInFields(retryHtml, 'sop3');
    assert.equal(corrected.iid, attempt.iid);
    assert.equal(retryHtml.includes(username), username === 'unregistered');

    const resume = new URL(contract.resume.path, contract.entry.origin);
    resume.searchParams.set('sessionDataKey', request);
    const ignoredResume = redirectTo(await harness.send(resume), contract.authorizationErrors.oauthError, resume.origin);
    assert.equal(ignoredResume.searchParams.get('oauthErrorMsg'), staging.identityAuthorizationResumeErrors.clientOmitted.description);

    const waiting = redirectTo(await submitAuthentication(harness, corrected), contract.waiting, contract.entry.origin);
    assert.equal(waiting.searchParams.get('sessionDataKey'), request);
    const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
    const approved = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
    const resumed = redirectTo(approved, contract.resume, contract.entry.origin);
    const callback = redirectTo(await harness.send(resumed), contract.success, appOrigin);
    assert.equal(callback.searchParams.get('state'), 'identifier-retry-state');
    assert.ok(callback.searchParams.has('code'));
  });
}

test('Arabic browser sign-in posts the localized staging form and returns cancellation with the original state', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { arabic } = contract;
  const start = harness.client.authorize('arabic-browser-state');
  start.searchParams.set('ui_locales', arabic.language);
  const { html } = await openLogin(harness, start);
  const layout = new RegExp(`<html lang="${arabic.language}" dir="${arabic.contentDirection}">`);
  assert.match(html, layout);
  assert.ok(html.includes(arabic.rememberMeLabel));
  const fields = browserSignInFields(html, 'sop3');
  const submitButton = 'basicPasswordForm-submitButton';
  assert.deepEqual([...html.matchAll(/<(?:select|input|button)\b[^>]*\bname="([^"]+)"/g)].map(([, name]) => name),
    contract.commonAuth.loginFormFields);
  assert.equal(fields[submitButton], arabic.loginButtonValue);
  assert.equal((await submitAuthentication(harness, { ...fields, [submitButton]: 'Login' })).status, 400);
  const waiting = redirectTo(await submitAuthentication(harness, fields), contract.waiting, contract.entry.origin);
  assert.equal(waiting.searchParams.get('ui_locales'), arabic.language);
  const response = await harness.send(waiting);
  assert.equal(response.headers.get('content-type'), contract.waiting.contentType);
  const waitingHtml = await response.text();
  assert.match(waitingHtml, layout);
  assert.ok(waitingHtml.includes(arabic.approvalTitle));
  assert.ok(waitingHtml.includes(arabic.cancelLabel));
  const routes = readBrowserWaiting(waitingHtml, waiting);
  assert.equal(routes.cancelFields.cancelOnWeb, contract.browserCancellation.formFlag);
  const canceled = await submitBrowserDecision(signingBrowser(harness), routes, 'cancel');
  const callback = redirectTo(canceled, contract.browserCancellation, appOrigin);
  assert.equal(callback.searchParams.get('error'), contract.browserCancellation.error);
  assert.equal(callback.searchParams.get('state'), 'arabic-browser-state');
  assert.equal(callback.searchParams.has('code'), false);
});

test('browser sign-in sends the staging form and poll fields before a phone decline', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { request, html } = await openLogin(harness, harness.client.authorize('phone-decline-state'));
  const login = browserSignInFields(html, 'sop3');
  const remember = contract.commonAuth.rememberMe;
  assert.ok(html.includes(`type="checkbox" name="${remember.field}" value="${remember.value}"${remember.checkedByDefault ? ' checked' : ''}`));
  assert.equal(login.sessionDataKey, request);
  assert.equal(login.tocommonauth, 'true');
  const selected = await submitAuthentication(harness, { ...login, [remember.field]: remember.value });
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
  assert.deepEqual(Object.keys(routes.resumeFields), contract.commonAuth.resumeFormFields);
  assert.equal(routes.resumeFields.cancelOnWeb, '');
  assert.equal(routes.resumeFields.username, '');
  assert.equal(routes.resumeFields.password, '');

  assert.equal(routes.context.pathname, contract.loginContext.path);
  assert.deepEqual([...routes.context.searchParams.keys()].sort(), contract.loginContext.queryFields);
  assert.deepEqual(await assertResponse(await harness.send(routes.context), contract.loginContext), { status: 'success' });
  assert.equal(routes.status.pathname, contract.transactionStatus.path);
  assert.deepEqual([...routes.status.searchParams.keys()].sort(), contract.transactionStatus.queryFields);
  const { code, isConfirmed } = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.deepEqual({ code, isConfirmed }, contract.transactionStatus.pending);
  const mismatched = new URL(routes.status);
  mismatched.searchParams.set('trx', 'unrelated-transaction');
  await assertPollingError(await harness.send(mismatched), 'No record found for trxId unrelated-transaction');

  const phone = await signingBrowser(harness)(routes.phone, { ...routes.resumeFields, decision: 'decline' });
  assert.equal(phone.status, 303);
  const terminal = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.deepEqual({ code: terminal.code, isConfirmed: terminal.isConfirmed }, contract.transactionStatus.declined);
  const declined = await submitAuthentication(harness, routes.resumeFields);
  const callback = redirectTo(declined, contract.browserCancellation, appOrigin);
  assert.equal(callback.searchParams.get('state'), 'phone-decline-state');
  assert.equal(callback.searchParams.get('error'), contract.browserCancellation.error);
  assert.deepEqual([...callback.searchParams.keys()], contract.browserCancellation.queryOrder);
  assert.equal(declined.headers.get('set-cookie'), null);
  assert.equal(declined.headers.get('Cache-Control'), null);
  for (const ageMs of [0, 5000]) {
    harness.advance(ageMs);
    const status = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
    assert.deepEqual({ code: status.code, isConfirmed: status.isConfirmed }, contract.transactionStatus.declineCompleted);
  }
});

test('a second browser authorization in the same provider session issues a fresh code', async () => {
  const harness = setup();
  const { code, cookie } = await authorize(harness, 'sop3');
  const browser = staging.browserAuthentication;
  const authorization = harness.client.authorize('reused-browser-state');
  const entry = redirectTo(await harness.send(authorization), browser.entry, browser.entry.origin);
  const response = await harness.send(entry, { headers: { Cookie: cookie } });
  const callback = redirectTo(response, browser.success, appOrigin);
  const freshCode = callback.searchParams.get('code');
  assert.ok(freshCode);
  assert.notEqual(freshCode, code);
  assert.equal(callback.searchParams.get('state'), 'reused-browser-state');
  assert.equal((await harness.client.exchange(freshCode)).uuid, personas.sop3.profile.uuid);
});

test('a three-minute override reproduces the sampled staging timeout and retry page', async () => {
  const contract = staging.browserAuthentication;
  const harness = setup({ auth: { ...auth, browserWaitSeconds: contract.timeout.seconds } });
  const { request, html, pageCookie: cookie } = await openLogin(harness, harness.client.authorize('expired-browser-state'));
  harness.advance(175 * 1_000);
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const waitingPage = await harness.send(waiting, { headers: { Cookie: cookie } });
  assert.equal(waitingPage.headers.get('Set-Cookie'), null);
  const waitingHtml = await waitingPage.text();
  assert.match(waitingHtml, /data-timeout="180000"/);
  const routes = readBrowserWaiting(waitingHtml, waiting);
  const submittedTimeout = contract.timeout.submittedBrowserTimeout;
  const timeoutForm = { ...routes.resumeFields, cancelOnWeb: contract.timeout.formFlag };
  harness.advance(contract.timeout.seconds * 1_000 - 1);
  const pending = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.equal(pending.isConfirmed, contract.transactionStatus.pending.isConfirmed);
  assert.equal((await submitAuthentication(harness, timeoutForm)).status, 400);
  harness.advance((submittedTimeout.submittedAtSeconds - contract.timeout.seconds) * 1000 + 1);
  const expiration = await submitAuthentication(harness, timeoutForm);
  const retry = redirectTo(expiration, contract.timeout, contract.entry.origin);
  assert.deepEqual([...retry.searchParams.keys()], submittedTimeout.retryQueryOrder);
  assert.deepEqual(retry.searchParams.getAll('authFlowId'), [request, request]);
  assert.match(retry.searchParams.get('errorKey') ?? '', uuid);
  await assertExpiredAuthorizationResume(harness, request);
  for (const elapsed of [0, submittedTimeout.pendingAfterSeconds * 1000]) {
    harness.advance(elapsed);
    const status = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
    assert.deepEqual({ code: status.code, isConfirmed: status.isConfirmed }, contract.transactionStatus.pending);
  }
  assert.deepEqual(await assertResponse(await harness.send(routes.context), contract.loginContext), { status: 'success' });
  const retryPage = await harness.send(retry, { headers: { Cookie: cookie } });
  assert.equal(retryPage.status, 200);
  assert.equal(retryPage.headers.get('content-type'), contract.timeout.retryContentType);
  assert.equal(retryPage.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
  assert.equal(retryPage.headers.get('location'), null);
  assert.equal(retryPage.headers.get('Set-Cookie'), null);
  const retryHead = await harness.send(retry, { method: 'HEAD', headers: { Cookie: cookie } });
  assert.equal(retryHead.status, retryPage.status);
  assert.deepEqual([...retryHead.headers], [...retryPage.headers]);
  assert.equal(await retryHead.text(), '');
  const retryHtml = await retryPage.text();
  assert.match(retryHtml, /<title>UAE PASS<\/title>/);
  assert.match(retryHtml, /Looks like something went wrong at our end\./);
  assert.doesNotMatch(retryHtml, /<form\b/);
  assert.equal(expiration.headers.get('set-cookie'), null);
  assert.equal(expiration.headers.get('Cache-Control'), null);
  harness.advance((submittedTimeout.approvedAtSeconds - submittedTimeout.submittedAtSeconds - submittedTimeout.pendingAfterSeconds) * 1000);
  assert.equal((await signingBrowser(harness)(routes.phone, { ...routes.resumeFields, decision: 'approve' })).status, 303);
  const late = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.deepEqual({ code: late.code, isConfirmed: late.isConfirmed }, contract.transactionStatus.approved);
  const resumed = await submitAuthentication(harness, routes.resumeFields);
  const lateRetry = redirectTo(resumed, contract.timeout, contract.entry.origin);
  assert.deepEqual([...lateRetry.searchParams.keys()], submittedTimeout.retryQueryOrder);
  assert.deepEqual(lateRetry.searchParams.getAll('authFlowId'), [request, request]);
  assert.equal(lateRetry.searchParams.has('code'), false);
  const resume = new URL(contract.resume.path, contract.entry.origin);
  resume.searchParams.set('sessionDataKey', request);
  const lateResumeError = redirectTo(await harness.send(resume), contract.authorizationErrors.oauthError, contract.entry.origin);
  assert.equal(lateResumeError.searchParams.get('oauthErrorCode'), staging.identityAuthorizationResumeErrors.clientOmitted.code);

  const fresh = await authorize(harness, 'sop3');
  assert.notEqual(fresh.resume.searchParams.get('sessionDataKey'), request);
  assert.equal((await harness.client.exchange(fresh.code)).uuid, personas.sop3.profile.uuid);
  await assertExpiredAuthorizationResume(harness, request);
});

test('provider polling stays pending when the browser timeout submission is delayed', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { html } = await openLogin(harness, harness.client.authorize('delayed-browser-timeout'));
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
  harness.advance(contract.timeout.statusStillPendingAtSeconds * 1_000);
  const status = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.deepEqual({ code: status.code, isConfirmed: status.isConfirmed }, contract.transactionStatus.pending);
  const timedOut = await submitAuthentication(harness, { ...routes.resumeFields, cancelOnWeb: contract.timeout.formFlag });
  redirectTo(timedOut, contract.timeout, contract.entry.origin);
});

test('Android approval just before the browser deadline issues an exchangeable code', async () => {
  const contract = staging.browserAuthentication;
  const harness = setup({ auth: { ...auth, browserWaitSeconds: contract.timeout.seconds } });
  const { androidApprovalBeforeDeadline: timely } = contract.timeout;
  const state = 'timely-android-approval';
  const { html } = await openLogin(harness, harness.client.authorize(state));
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
  harness.advance(timely.pendingAtSeconds * 1_000);
  const pending = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.equal(pending.isConfirmed, contract.transactionStatus.pending.isConfirmed);

  harness.advance((timely.approvedAtSeconds - timely.pendingAtSeconds) * 1_000);
  const browser = await submitBrowserDecision(signingBrowser(harness), routes, 'approve');
  const resume = redirectTo(browser, contract.resume, contract.entry.origin);
  const response = await harness.send(resume);
  const callback = redirectTo(response, contract.success, appOrigin);
  assert.equal(callback.searchParams.get('state'), state);
  assert.equal(callback.searchParams.has('code'), timely.codeIssued);
  const code = callback.searchParams.get('code');
  assert.ok(code);
  await harness.client.exchange(code);
  assert.equal(exchangeAt(harness, 0).response.status, timely.exchangeStatus);
});

test('a late Android approval updates polling while the browser resume reaches retry', async () => {
  const contract = staging.browserAuthentication;
  const late = contract.timeout.lateAndroidApproval;
  const harness = setup({ auth: { ...auth, browserWaitSeconds: contract.timeout.seconds } });
  const { html } = await openLogin(harness, harness.client.authorize('late-android-approval'));
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
  harness.advance(late.pendingAtSeconds * 1_000);
  const pending = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.equal(pending.isConfirmed, contract.transactionStatus.pending.isConfirmed);

  harness.advance((late.approvedAtSeconds - late.pendingAtSeconds) * 1_000);
  const approved = await signingBrowser(harness)(routes.phone, { ...routes.resumeFields, decision: 'approve' });
  assert.equal(approved.status, 303);
  const poll = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.equal(poll.isConfirmed, contract.transactionStatus.approved.isConfirmed);

  harness.advance((late.resumeAtSeconds - late.approvedAtSeconds) * 1_000);
  const response = await submitAuthentication(harness, routes.resumeFields);
  const retry = redirectTo(response, { ...contract.timeout, status: late.resumeStatus, path: late.resumePath }, contract.entry.origin);
  assert.deepEqual([...retry.searchParams.keys()], late.resumeQueryOrder);
  assert.equal(retry.searchParams.has('code'), late.codeIssued);
  assert.equal(response.headers.get('set-cookie'), null);
});

test('the simulated phone accepts decisions only during the five-minute approval window', async () => {
  const contract = staging.browserAuthentication;
  const { pending, approved, declined } = contract.transactionStatus;
  for (const decision of ['approve', 'decline'] as const) {
    const confirmed = decision === 'approve' ? approved : declined;
    for (const [ageMs, status, confirmation] of [[299_999, 303, confirmed], [300_000, 400, pending]] as const) {
      const harness = setup();
      const { html } = await openLogin(harness, harness.client.authorize('phone-approval-expiry'));
      const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
      const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
      const routes = readBrowserWaiting(await (await harness.send(waiting)).text(), waiting);
      harness.advance(ageMs);
      const response = await signingBrowser(harness)(routes.phone, { ...routes.resumeFields, decision });
      assert.equal(response.status, status);
      const poll = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
      assert.equal(poll.isConfirmed, confirmation.isConfirmed);
    }
  }
});

test('the default browser wait expires at the five-minute approval cutoff', async () => {
  const harness = setup();
  const contract = staging.browserAuthentication;
  const { html } = await openLogin(harness, harness.client.authorize('five-minute-browser'));
  const selected = await submitAuthentication(harness, browserSignInFields(html, 'sop3'));
  const waiting = redirectTo(selected, contract.waiting, contract.entry.origin);
  const waitingHtml = await (await harness.send(waiting)).text();
  assert.match(waitingHtml, /data-timeout="300000"/);
  const routes = readBrowserWaiting(waitingHtml, waiting);
  const timeoutForm = { ...routes.resumeFields, cancelOnWeb: contract.timeout.formFlag };
  harness.advance(300_000 - 1);
  assert.equal((await submitAuthentication(harness, timeoutForm)).status, 400);
  harness.advance(1);
  redirectTo(await submitAuthentication(harness, timeoutForm), contract.timeout, contract.entry.origin);
});

test('logout clears the shared test session through the observed provider redirects', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const job = await harness.client.startSigning('qualified');
  const headers = { Cookie: cookie };
  await openSigningReview(signingBrowser(harness, headers), job.approval);

  const contract = staging.browserLogout;
  const identityOrigin = staging.browserAuthentication.entry.origin;
  const logout = harness.client.logout();
  logout.searchParams.set('state', 'logout-state');
  const clearSession = redirectTo(await harness.send(logout), contract.identityLogout, identityOrigin);
  const cleared = await harness.send(clearSession, { headers });
  const signingLogout = redirectTo(cleared, contract.signingLogout, origin);
  assert.equal(signingLogout.searchParams.get('state'), 'logout-state');
  assert.equal(cleared.headers.get('Cache-Control'), null);
  assert.equal(cleared.headers.getSetCookie()[0],
    'commonAuthId=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Path=/; Secure; HttpOnly; SameSite=None');
  assert.match(cleared.headers.get('set-cookie') ?? '', /Max-Age=0/);
  const returned = redirectTo(await harness.send(signingLogout), contract.return, appOrigin);
  assert.equal(returned.href, auth.logoutRedirectUri);
  assert.equal((await harness.send(job.approval, { headers })).status, 404);
});
