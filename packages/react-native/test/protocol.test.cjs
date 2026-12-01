const { test } = require('node:test');
const assert = require('node:assert/strict');
// Node supplies the WHATWG URL implementation for these protocol-only tests.
require.cache[require.resolve('react-native-url-polyfill')] = { exports: { URL } };
const p = require('../dist/protocol');
const { signInMessage } = require('../dist/messages');
const config = {
  environment: 'staging',
  clientId: 'synthetic',
  redirectUri: 'https://example.test/return?channel=mobile',
  callbackScheme: 'demo',
};
const ingress = (query) => p.parse(config.redirectUri + '&' + query);
test('registered settings distinguish provider redirect from app-return scheme', () => {
  p.validate(config);
  for (const patch of [
    { environment: 'local' },
    { callbackScheme: undefined },
    { callbackScheme: null },
    { callbackScheme: 'uaepass' },
    { callbackScheme: 'https' },
    { clientId: ' ' },
    { scopes: [] },
    { scopes: ['two scopes'] },
    { redirectUri: 'http://localhost/' },
    { redirectUri: 'https://example.test?code=' },
    { redirectUri: 'https://example.test#' },
  ])
    assert.throws(() => p.validate({ ...config, ...patch }), TypeError);
  for (const environment of ['staging', 'production'])
    for (const installed of [true, false]) {
      const url = new URL(
        p.authorizeUrl(
          { ...config, environment, scopes: ['one', 'two'] },
          'state',
          installed,
          'ar',
        ),
      );
      assert.equal(url.hostname, p.apiHost(environment));
      assert.equal(url.searchParams.get('ui_locales'), 'ar');
      assert.equal(url.searchParams.get('scope'), 'one two');
      assert.equal(url.searchParams.get('redirect_uri'), config.redirectUri);
      assert.equal(url.searchParams.get('acr_values').includes('mobileondevice'), installed);
    }
});
test('only the correlated registered callback returns a grant or cancellation', () => {
  const result = (url) => p.grantResult(url, config, 's');
  assert.deepEqual(result(ingress('state=s&code=once')), {
    type: 'success',
    value: { code: 'once', redirectUri: config.redirectUri },
  });
  for (const error of ['invalid_request', 'login_required', 'access_denied', 'cancelledOnApp'])
    assert.deepEqual(result(ingress('state=s&error=' + error)), { type: 'cancelled' });
  for (const query of [
    'state=s&state=s&code=c',
    'state=s&code=c&error=access_denied',
    'state=no&code=c',
    'state=s&code=%20',
    'state=s&code=a&code=b',
    'state=s&error=server_error',
    'state=s&code=c&channel=mobile',
    'state=s&error=access_denied&error=access_denied',
    'state=s&code=c#fragment',
  ])
    assert.equal(result(ingress(query)).type, 'failure');
  assert.equal(ingress('state=s&code=%FF'), undefined);
  assert.equal(
    result(new URL('https://example.test/wrong?channel=mobile&state=s&code=c')).type,
    'failure',
  );
});
test('app handoff retains both provider return destinations and consumes only correlated app callbacks', () => {
  const url = new URL('uaepass://digitalid-users-ids/signatures/test');
  url.searchParams.set('successURL', 'https://stg-ids.uaepass.ae/return?status=success');
  url.searchParams.set('failureURL', 'https://stg-id.uaepass.ae/return?status=failure');
  url.searchParams.append('session', 'one');
  url.searchParams.append('session', 'two');
  const handoff = p.makeHandoff(url, 'staging', 'demo', 's');
  const launch = new URL(handoff.launch);
  assert.equal(launch.protocol, 'uaepassstg:');
  assert.deepEqual(launch.searchParams.getAll('session'), ['one', 'two']);
  assert.equal(launch.searchParams.get('successURL'), 'demo://success?state=s');
  assert.equal(
    p.resume(new URL(launch.searchParams.get('failureURL')), 'demo', 's', handoff.destinations),
    url.searchParams.get('failureURL'),
  );
  for (const stale of ['another://success?state=s', 'demo://success?state=old', 'demo://success'])
    assert.equal(p.resume(new URL(stale), 'demo', 's', handoff.destinations), undefined);
  for (const malformed of [
    'demo://success/path?state=s',
    'demo://other?state=s',
    'demo://success?state=s&state=s',
  ])
    assert.equal(p.resume(new URL(malformed), 'demo', 's', handoff.destinations), false);
  for (const invalid of [
    'http://stg-id.uaepass.ae',
    'https://id.uaepass.ae',
    'https://stg-id.uaepass.ae.test',
    'https://stg-id.uaepass.ae:8443',
    'https://user@stg-id.uaepass.ae',
    'https://stg-id.uaepass.ae/#',
  ]) {
    const modified = new URL(url);
    modified.searchParams.set('successURL', invalid);
    assert.equal(p.makeHandoff(modified, 'staging', 'demo', 's'), undefined);
  }
  url.searchParams.append('SuccessUrl', url.searchParams.get('successURL'));
  assert.equal(p.makeHandoff(url, 'staging', 'demo', 's'), undefined);
});
test('signing validates the task, finish and review URLs independently', () => {
  const approvalUri =
    'https://stg-id.uaepass.ae/trustedx-resources/esignsp/v2/ui?signerProcessId=fixture-1';
  const input = {
    approvalUri,
    finishCallbackUri: 'http://localhost:8787/signing/finish',
    callbackScheme: 'demo',
  };
  assert.equal(p.approvalProcess('staging', input), 'fixture-1');
  for (const patch of [
    { approvalUri: approvalUri + '&signerProcessId=x' },
    { approvalUri: approvalUri.replace('stg-id', 'id') },
    { approvalUri: approvalUri.replace('https://', 'https://@') },
    { finishCallbackUri: input.finishCallbackUri + '?status=done' },
    { finishCallbackUri: 'http://example.test/f' },
    { callbackScheme: 'uaepassstg' },
  ])
    assert.throws(
      () => p.approvalProcess('staging', { ...input, ...patch }),
      p.UaePassSigningLaunchError,
    );
  const review = new URL(approvalUri.split('?')[0] + '/documents/0?x_correlation_id=id');
  assert.equal(p.reviewDocument(review, new URL(approvalUri)), true);
  review.searchParams.append('extra', 'x');
  assert.equal(p.reviewDocument(review, new URL(approvalUri)), false);
});
test('both locales provide host-supplied eligibility messages', () => {
  for (const locale of ['en', 'ar']) {
    assert.equal(signInMessage({ type: 'success', value: 1 }, locale, 'Example'), null);
    assert.match(signInMessage(p.failed('registeredUsersOnly'), locale, 'Example'), /Example/);
    assert.ok(signInMessage(p.cancelled, locale, 'Example'));
  }
});
