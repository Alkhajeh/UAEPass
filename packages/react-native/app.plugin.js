const { withInfoPlist, withAndroidManifest, AndroidConfig } = require('expo/config-plugins');
module.exports = function withUaePass(config, { callbackScheme } = {}) {
  if (
    typeof callbackScheme !== 'string' ||
    !/^[a-z][a-z0-9+.-]*$/.test(callbackScheme) ||
    ['http', 'https', 'uaepass', 'uaepassstg'].includes(callbackScheme)
  )
    throw Error('Supply a custom UAE PASS callbackScheme');
  config = withInfoPlist(config, (mod) => {
    const info = mod.modResults;
    info.LSApplicationQueriesSchemes = [
      ...new Set([...(info.LSApplicationQueriesSchemes ?? []), 'uaepass', 'uaepassstg']),
    ];
    info.CFBundleURLTypes ??= [];
    if (!info.CFBundleURLTypes.some((item) => item.CFBundleURLSchemes?.includes(callbackScheme)))
      info.CFBundleURLTypes.push({ CFBundleURLSchemes: [callbackScheme] });
    return mod;
  });
  return withAndroidManifest(config, (mod) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const filters = (activity['intent-filter'] ??= []);
    for (const host of ['success', 'failure']) {
      const registered = filters.some(
        (filter) =>
          filter.action?.some((a) => a.$['android:name'] === 'android.intent.action.VIEW') &&
          ['DEFAULT', 'BROWSABLE'].every((name) =>
            filter.category?.some((c) => c.$['android:name'] === 'android.intent.category.' + name),
          ) &&
          filter.data?.some(
            (d) => d.$['android:scheme'] === callbackScheme && d.$['android:host'] === host,
          ) &&
          filter.data.every((d) =>
            Object.keys(d.$).every((k) => ['android:scheme', 'android:host'].includes(k)),
          ),
      );
      if (registered) continue;
      filters.push({
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        category: ['DEFAULT', 'BROWSABLE'].map((name) => ({
          $: { 'android:name': 'android.intent.category.' + name },
        })),
        data: [{ $: { 'android:scheme': callbackScheme, 'android:host': host } }],
      });
    }
    return mod;
  });
};
