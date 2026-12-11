# UAE PASS repository guide

## Packages

- `packages/flutter` is the Android, iOS, and Web plugin. Keep `package:uaepass/uaepass.dart` as the public entry point. [Flutter integration guide](packages/flutter/README.md)
- `packages/flutter/example` is the runnable Flutter demo. It uses the local plugin and can opt in to the local Node staging backend. [Flutter demo guide](packages/flutter/example/README.md)
- `packages/react-native` is the Android and iOS React Native SDK. Its Expo example uses the same optional Node staging backend as Flutter. [React Native integration guide](packages/react-native/README.md)
- `shared/button-artwork` owns the official source drawings, reference images, accessibility labels, layout widths and generated catalogs used by the client SDKs. [Artwork maintenance guide](shared/button-artwork/README.md)
- `packages/node` is the server-only TypeScript SDK. Use Node.js 22+ and npm from this directory, with its own lockfile. The staging backend example lives in `packages/node/example`. [Node SDK guide](packages/node/README.md)
- `testing/uaepass-simulator` is a private, synthetic UAE PASS provider for tests and local demos. It is TypeScript with the Node SDK's compiler settings, its own lockfile, and no published package. [Simulator guide](testing/uaepass-simulator/README.md) · [Staging parity tracker](testing/uaepass-simulator/PARITY.md)

## Development checks

For Flutter changes, use the Flutter version pinned in CI and run these commands from both `packages/flutter` and `packages/flutter/example`. [Flutter CI workflow](.github/workflows/flutter.yml)

```sh
flutter pub get
dart format --output=none --set-exit-if-changed lib test
flutter analyze --no-pub
flutter test --no-pub
```

For Node changes, run these commands from `packages/node`. The test script also builds the TypeScript SDK.

```sh
npm ci
npm test
```

For React Native changes, run `npm ci`, `npm test`, `npm run lint`, `npm run format:check`, and `bash scripts/check-packed.sh` from `packages/react-native`. The build prepares the SDK's native catalog, button metadata and provenance from the shared artwork. The example installs the built package locally and uses the SDK’s lint configuration. Run `npm ci`, `npm run lint`, and `npm run typecheck` in the example.

For simulator changes, run the same commands from `testing/uaepass-simulator`. Before a refactor, run `npm run traffic:record`, then `npm run traffic:compare` afterwards to confirm every request and response is unchanged.

For .NET changes, run these commands from `packages/dotnet` with the .NET 10 SDK. The HTTP integration tests use the simulator and require Node.js 22+ and npm. The SDK and staging demo run on .NET alone. [.NET CI workflow](.github/workflows/dotnet.yml)

```sh
npm ci --prefix ../../testing/uaepass-simulator
npm run build --prefix ../../testing/uaepass-simulator
dotnet build -c Release
dotnet format UaePass.slnx --verify-no-changes --no-restore
dotnet test -c Release --no-build
dotnet pack src/Alkhajeh.UaePass.Server -c Release --no-build -o artifacts
bash tools/test-package.sh
```

If `artifacts` contains multiple versions, pass the newly built `.nupkg` path to `tools/test-package.sh`.

Pull request CI starts in [ci.yml](.github/workflows/ci.yml). Markdown and Dependabot configuration changes alone skip package builds and CodeQL scans. CI validates changed Dependabot configuration and tests the change filters. Shared artwork changes run the generation, Flutter, React Native and simulator checks. Package changes run the affected checks. CI infrastructure changes and pushes to `main` run every check. The `ci-ok` and `codeql-ok` jobs report CI and scan completion independently. Review security alerts separately.

[CodeQL](.github/workflows/codeql.yml) uses the [shared change filters](.github/scripts/changes.sh). When scanning a pull request, it checks Actions, C#, JavaScript/TypeScript and Python and selects the affected native builds. Swift analysis runs for Flutter plugin or example iOS files, dependency and build configuration, and CI infrastructure changes. Regular Flutter iOS CI still builds Dart and artwork changes. Pushes to `main`, scheduled scans and manual runs cover all languages.

Both iOS CI builds target unsigned physical devices. In the Flutter example, keep the Xcode WebView package reference alongside FlutterFramework. Flutter adds a local override for the plugin so Xcode can compile the checked-in Swift sources. The matching WebView override keeps SwiftPM from looking for a second copy beside the plugin.

When the optional demo's exchange interface changes, run both sets of checks and verify the exchange end to end. [Staging demo setup](README.md#optional-end-to-end-staging-demo)

## Integration boundaries

- Preserve Flutter's authorization-state validation, registered redirect checks, and native callback cleanup. The host backend exchanges the authorization code and owns eligibility, account linking, and app sessions.
- Keep live provider secrets and access tokens on the backend. Use only the UAE PASS public staging credentials in the demos. Use synthetic test fixtures and keep authorization codes, tokens, and profile data out of logs.
- Validate provider responses, keep `uuid` and `sub` distinct, and preserve sanitized, typed errors. Use the exact registered redirect URI and exchange each code once.
- Keep bundled artwork traceable to [the shared artwork manifest](shared/button-artwork/manifest.json). When changing artwork, run the complete variant matrix in the existing button tests and verify English and Arabic in the demo.

## Documentation and releases

- Document host integration in the relevant SDK README and demo setup in the example README. Use the GitHub repository root for package repository URLs. Set npm’s `repository.directory` to the package’s directory in this repository.
- To refresh the catalogs from the checked-in sources, use Python 3.11 with `resvg-py==0.5.0`, then run `python shared/button-artwork/tools/generate.py` and `python packages/flutter/tool/sync_button_artwork.py` from the repository root. Both commands support `--check`. Both native SDKs ship the same catalog. Flutter Web requests one group per wording, language and shape as needed. The Flutter render test compares the drawings against the shared PNG references.
- When checking release contents, run `flutter pub publish --dry-run` from `packages/flutter` or `npm pack --dry-run` from `packages/node`, as applicable.
- Flutter release tags use `flutter-v<version>` on the merged release commit. Match the tag version to the Flutter pubspec and changelog, and complete the [Flutter release checklist](#flutter-release-checklist). Pushing the tag starts the pub.dev workflow. [Publish workflow](.github/workflows/publish-flutter.yml)
- Node release tags use `node-v<version>` on the merged release commit, matching `packages/node/package.json`. Set up `publish-node.yml` as a GitHub Actions Trusted Publisher with direct publish permission on npm before pushing the first Node release tag. [Node publish workflow](.github/workflows/publish-node.yml) · [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
- React Native release tags use `react-native-v<version>` on the merged release commit, matching `packages/react-native/package.json`. The workflow runs the React Native SDK checks and both Expo builds before publishing. [React Native publish workflow](.github/workflows/publish-react-native.yml)
- Use the `pub.dev` environment for Flutter and the `npm` environment for both npm packages. Configure each npm package’s trusted publisher with its own workflow filename, the `npm` environment and direct publish permission. The workflows verify that the tag matches the package version and points to a commit on `main`.
- Before the first React Native release, allow `react-native-v*` alongside `node-v*` in the `npm` environment’s deployment tag rules. Add `react-native-v*` to the admin-only "Release tags" ruleset alongside `flutter-v*` and `node-v*`. The `pub.dev` environment accepts `flutter-v*` tags.

### Flutter release checklist

- Verify UAE PASS app handoff and the embedded-browser fallback on Android and iOS in staging. [Flutter staging demo](packages/flutter/example/README.md)
- Verify Flutter Web approval, cancellation, backend exchange, and logout in English and Arabic. Include a cold browser return and confirm the code exchange starts within 10 seconds. [Demo backend exchange](packages/flutter/example/README.md#optional-backend-exchange) · [UAE PASS exchange timing](https://docs.uaepass.ae/faq/common-integration-issues)
