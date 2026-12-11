# UAE PASS repository guide

## Packages

Client SDKs handle sign-in and open signing approvals. Server SDKs exchange authorization codes, manage PDF signing and verify signatures. Both client examples can use either staging backend.

- [Flutter](packages/flutter/README.md) (`packages/flutter`) supports Android, iOS and Web. Keep `package:uaepass/uaepass.dart` as the public entry point. [Flutter example](packages/flutter/example/README.md)
- [React Native](packages/react-native/README.md) (`packages/react-native`) supports Android and iOS. [Expo example](packages/react-native/example/README.md)
- [Node.js](packages/node/README.md) (`packages/node`) is the server-only TypeScript SDK for Node.js 22+. [Node staging backend](packages/node/example/README.md)
- [.NET](packages/dotnet/README.md) (`packages/dotnet`) targets .NET 10. [ASP.NET Core staging backend](packages/dotnet/example/README.md)
- [Shared artwork](shared/button-artwork/README.md) (`shared/button-artwork`) owns the official drawings, reference images, accessibility labels, layout widths and generated catalogs.
- [Simulator](testing/uaepass-simulator/README.md) (`testing/uaepass-simulator`) is a private, unpublished TypeScript provider for tests and local demos. Use synthetic data only. [Staging parity tracker](testing/uaepass-simulator/PARITY.md)

## Working principles

- Follow existing package conventions and architecture. Keep changes focused and preserve unrelated work.
- Preserve public API compatibility unless a breaking change is explicitly requested.
- Add or update tests for behavior changes and bug fixes. Run affected checks and report failures or skipped checks with reasons.

## Cross-package consistency

- Align shared client features, API concepts, configuration, terminology and behavior. Keep equivalent server operations, models, validation, errors and security behavior consistent.
- Review corresponding SDKs, examples and documentation when shared functionality changes. Keep equivalent scenarios and demo API contracts aligned while respecting language idioms and platform capabilities.

## Dependencies and upgrades

- Follow official upgrade guides and use framework tooling to select compatible versions. Review breaking changes and supported runtimes before major upgrades.
- Prefer version ranges that reflect verified compatibility, especially for peer dependencies. Exact versions are appropriate when needed for framework compatibility, tooling or reproducible builds.
- Avoid overrides, forced installs and disabling compatibility checks. Document the reason for any necessary exception.
- Limit updates to relevant dependencies, respect each package's lockfile conventions and verify affected SDKs and examples.
- Pin external GitHub Actions and reusable workflows to the upstream release commit SHA with a version comment.

## Development checks

**Flutter.** Use the [Flutter version](.fvmrc) pinned for [CI](.github/workflows/flutter.yml) and CodeQL. FVM is optional. Run these commands from both `packages/flutter` and `packages/flutter/example`.

```sh
flutter pub get
dart format --output=none --set-exit-if-changed lib test
flutter analyze --no-pub
flutter test --no-pub
```

For changes affecting Flutter Web, also run these Chrome tests from the repository root.

```sh
(cd packages/flutter && flutter test --no-pub --platform chrome test/web_authorization_test.dart test/signing_client_test.dart)
(cd packages/flutter/example && flutter test --no-pub --platform chrome test/web_signing_test.dart)
```

Keep the example's Xcode WebView package reference alongside FlutterFramework. The local WebView override prevents SwiftPM from looking for a second copy beside the plugin.

**React Native.** From `packages/react-native`, run `npm ci`, `npm test`, `npm run lint`, `npm run format:check` and `bash scripts/check-packed.sh`. The test script builds the SDK and artwork for the example. [React Native CI](.github/workflows/react-native.yml)

Then run `npm ci`, `npx expo install --check`, `npm run lint` and `npm run typecheck` from `packages/react-native/example`. Use `npx expo install` for Expo-managed dependencies there and run `npx expo-doctor` when upgrading the Expo SDK.

**Node.js.** Run these commands from `packages/node`. The test script builds the SDK.

```sh
npm ci
npm test
```

**Simulator.** Run `npm ci` and `npm test` from `testing/uaepass-simulator` with Node.js 22+. For refactors, run `npm run traffic:record` before editing and `npm run traffic:compare` afterwards to check for changes in recorded requests and responses. Simulator changes also trigger the .NET checks in CI.

**.NET.** Run these commands from `packages/dotnet` with the .NET 10 SDK. HTTP integration tests require the simulator, Node.js 22+ and npm. The SDK and demo run on .NET alone. [.NET CI](.github/workflows/dotnet.yml)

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

**Shared demo API.** When the code exchange or signing contract changes, run checks for the affected clients and both backends. Verify the changed flow end to end with each backend. [Staging demo setup](README.md#optional-end-to-end-staging-demo)

**Shared artwork.** With Python 3.11 and `resvg-py==0.5.0`, run `python shared/button-artwork/tools/generate.py` then `python packages/flutter/tool/sync_button_artwork.py` from the repository root. Use `--check` on both to verify without regenerating. Run the client SDK and simulator checks, cover the full button variant matrix and verify English and Arabic in the demos.

[CI](.github/workflows/ci.yml) and [CodeQL](.github/workflows/codeql.yml) use [shared change filters](.github/scripts/changes.sh). Markdown-only pull requests skip package builds and scans. CodeQL queues pushes to `main` and cancels superseded pull request runs. Check `ci-ok` and `codeql-ok` independently and review security alerts separately.

## Integration boundaries

- Preserve client authorization-state validation, registered redirect checks and native callback cleanup. The host backend exchanges each code once using the exact registered redirect URI and owns eligibility, account linking and app sessions.
- Keep provider secrets and access tokens on the backend. Use only public UAE PASS staging credentials in demos and synthetic fixtures in tests. Keep credentials, authorization codes, tokens, profile data, certificate subjects and PDF contents out of logs.
- Validate provider responses, keep `uuid` and `sub` distinct and preserve sanitized, typed errors.
- Never automatically retry signing process creation. Preserve operation-specific retry limits. After approval or dismissal, confirm the outcome on the backend. Verify the signed PDF and, where applicable, the expected signer before acceptance.
- Keep bundled artwork traceable to the [shared manifest](shared/button-artwork/manifest.json) and preserve localized accessibility labels.

## Documentation and releases

- Use the root README for SDK discovery, package READMEs for installation and integration, and example READMEs for demo setup. Update relevant instructions and examples when APIs, behavior, configuration or requirements change.
- Record user-facing changes in the affected package's `CHANGELOG.md` using its existing conventions. Highlight breaking changes and migration steps. Omit purely internal changes.
- Use the GitHub repository root for package repository URLs and set npm's `repository.directory` to the package directory.
- Before release, run the package checks and applicable staging checks. Verify package contents with `flutter pub publish --dry-run` from `packages/flutter` or `npm pack --dry-run` from `packages/node`, as applicable.
- On mobile, verify UAE PASS app handoff and embedded-browser fallback on each supported platform. On web, verify approval, cancellation, backend exchange and logout in English and Arabic. Include a cold browser return and confirm code exchange starts [within 10 seconds](https://docs.uaepass.ae/faq/common-integration-issues).
- Reserve version bumps for release work. Create or push release tags and publish packages only with explicit authorization. Pushing a release tag triggers publication.
- The [release check](.github/scripts/verify-release.sh) verifies the tagged commit is on `main` and the tag matches the package version before builds start. Match [`flutter-v<version>`](.github/workflows/publish-flutter.yml) to the pubspec and changelog, and [`node-v<version>`](.github/workflows/publish-node.yml) or [`react-native-v<version>`](.github/workflows/publish-react-native.yml) to the corresponding `package.json`.
- Keep all three tag patterns under the admin-only "Release tags" ruleset. Limit the `pub.dev` environment to `flutter-v*` and the `npm` environment to `node-v*` and `react-native-v*`. Configure each [npm trusted publisher](https://docs.npmjs.com/trusted-publishers/) with its own workflow filename, the `npm` environment and direct publish permission.
