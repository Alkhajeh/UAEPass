const { test } = require('node:test');
const assert = require('node:assert/strict');
const plugin = require('../app.plugin');
test('Expo registration is idempotent on host manifests with existing URL handlers', async () => {
  const options = { callbackScheme: 'ae.example.return' };
  const ios = {
    LSApplicationQueriesSchemes: ['other'],
    CFBundleURLTypes: [{ CFBundleURLSchemes: ['other'] }],
  };
  const activity = {
    $: { 'android:name': '.MainActivity' },
    'intent-filter': [
      {
        action: [{ $: { 'android:name': 'ae.example.INTERNAL' } }],
        data: [{ $: { 'android:scheme': options.callbackScheme, 'android:host': 'success' } }],
      },
      {
        action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
        category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
      },
    ],
  };
  const manifest = {
    manifest: {
      application: [{ $: { 'android:name': '.MainApplication' }, activity: [activity] }],
    },
  };
  const config = plugin({ name: 'test', slug: 'test' }, options);
  const run = async () => {
    await config.mods.ios.infoPlist({ modRequest: {}, modResults: ios });
    await config.mods.android.manifest({ modRequest: {}, modResults: manifest });
  };
  await run();
  const first = structuredClone({ ios, manifest });
  await run();
  assert.deepEqual({ ios, manifest }, first);
  assert.deepEqual(ios.LSApplicationQueriesSchemes, ['other', 'uaepass', 'uaepassstg']);
  assert.deepEqual(
    ios.CFBundleURLTypes.map((t) => t.CFBundleURLSchemes),
    [['other'], [options.callbackScheme]],
  );
  assert.deepEqual(
    activity['intent-filter']
      .filter((f) => f.action.some((a) => a.$['android:name'] === 'android.intent.action.VIEW'))
      .flatMap((f) => f.data ?? [])
      .map((d) => d.$['android:host']),
    ['success', 'failure'],
  );
  for (const scheme of [undefined, null, true, 'https', 'uaepass', 'invalid scheme', '']) {
    assert.throws(() => plugin({ name: 'test', slug: 'test' }, { callbackScheme: scheme }));
  }
});
