#!/usr/bin/env bash
# Exercise a tarball in a fresh bare React Native app, with no monorepo asset resolution.
set -euo pipefail
package_root="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
cd "$package_root"
npm pack --pack-destination "$scratch" --quiet
tar -tzf "$scratch"/*.tgz > "$scratch/contents.txt"
node - "$scratch/contents.txt" <<'JS'
const assert = require('node:assert/strict');
const files = require('node:fs').readFileSync(process.argv[2], 'utf8').trim().split('\n');
assert.deepEqual(files.filter(f => f.startsWith('package/vector-assets/')).sort(), [
  'package/vector-assets/button-vectors.json', 'package/vector-assets/provenance.json',
]);
assert.deepEqual(files.filter(f => /\.(?:png|svg)$|artwork\.generated|\/(?:references|web-buttons)\//.test(f)), []);
JS
cd "$scratch"
npx --yes @react-native-community/cli@21.0.0 init UaePassBare --version 0.88.1 --skip-install --skip-git-init --pm npm
cd UaePassBare
# Keep a bare host on the oldest supported React Native version while the demo tests 0.89.
npm install "$scratch"/*.tgz react-native-webview@14.0.1 react-native-pdf@7.0.5 react-native-blob-util@1.2.0 react-native-safe-area-context@5.11.1 react-native-svg@15.16.2 --no-audit --no-fund
cat > App.tsx <<'TSX'
import React from 'react';
import {UaePassProvider, UaePassSignInButton, UaePassClient} from '@alkhajeh/uaepass-react-native';
const client = new UaePassClient({environment:'staging',clientId:'sandbox_stage',
  redirectUri:'https://localhost:8000',callbackScheme:'ae.example.bare'});
export default function App() {
  return <UaePassProvider><UaePassSignInButton client={client} onResult={()=>{}}/></UaePassProvider>;
}
TSX
npx --no-install tsc --noEmit
npx --no-install react-native config > "$scratch/autolinking.json"
node - "$scratch/autolinking.json" <<'JS'
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const sdkRequire = createRequire(require.resolve('@alkhajeh/uaepass-react-native'));
const sdkPackage = require('@alkhajeh/uaepass-react-native/package.json');
assert.ok(sdkPackage.peerDependencies['react-native-svg'], 'SVG must be a host peer');
assert.equal(sdkPackage.dependencies['react-native-svg'], undefined);
assert.equal(sdkRequire.resolve('react-native-svg/package.json'), require.resolve('react-native-svg/package.json'));
const deps = require(process.argv[2]).dependencies;
const config = deps['@alkhajeh/uaepass-react-native'].platforms;
assert.ok(config.android?.packageInstance?.includes('UaePassPackage'));
assert.ok(config.ios?.podspecPath?.endsWith('UaePassReactNative.podspec'));
for (const name of ['react-native-webview', 'react-native-pdf', 'react-native-blob-util', 'react-native-safe-area-context', 'react-native-svg']) {
  assert.ok(deps[name]?.platforms.android?.packageInstance, name + ' Android autolinking');
  assert.ok(deps[name]?.platforms.ios?.podspecPath, name + ' iOS autolinking');
}
JS
for platform in android ios; do
  dest="$scratch/bundle-$platform"
  mkdir -p "$dest"
  npx --no-install react-native bundle --platform "$platform" --dev false --entry-file index.js --max-workers 2 \
    --bundle-output "$dest/app.js" --assets-dest "$dest"
  test -s "$dest/app.js"
done
