# UAE PASS for React Native

Use UAE PASS sign-in, logout, and single-document signing approval in an Android or iOS app. The SDK opens the installed UAE PASS app or the embedded sign-in page and returns a one-time authorization code. Your backend exchanges the code, establishes the app session, and verifies signed PDFs.

This package mirrors the Flutter SDK’s mobile flows and official English and Arabic buttons. Install it independently in a React Native app. The tested configuration uses React 19.3, React Native 0.88.1, and an Expo SDK 58 development build. The bare React Native baseline targets Android API 24 and iOS 15.1 or later. The Expo example targets iOS 16.4 or later.

## Install and register your app

To install a published version from npm, run this command in your app directory.

```sh
npm install @alkhajeh/uaepass-react-native
```

To install from source, run `npm ci && npm pack` in `packages/react-native`, then run `npm install /path/to/alkhajeh-uaepass-react-native-0.1.0.tgz` from your app directory.

The package includes the native modules, generated TypeScript declarations, and the shared UAE PASS vector artwork. The SDK uses `react-native-pdf` and `react-native-blob-util` to display signing documents, and `react-native-safe-area-context` to keep modal controls clear of system bars.

Register the **HTTPS redirect URI** for your mobile client with UAE PASS. The SDK checks the redirect URI and returned state before accepting an authorization code. Use the exact same URI for the backend exchange. Choose a separate lowercase **custom callback scheme** unique to your app for the return from the installed UAE PASS app. This example uses `ae.example.myapp`.

### Expo

The SDK shares the app’s `react-native-svg` and `react-native-webview` through required peer dependencies. Use `npx expo install react-native-svg react-native-webview` to select versions for your Expo SDK. The SVG peer range is `^15.16.0`. The Expo SDK 58 example uses 15.16.0. Add the config plugin to your app configuration and rebuild the development client. [Example guide](example/README.md)

```json
{
  "expo": {
    "plugins": [
      ["@alkhajeh/uaepass-react-native", {"callbackScheme": "ae.example.myapp"}]
    ]
  }
}
```

### Bare React Native

The React Native Community CLI discovers native modules from the app’s directly declared dependencies. Declare WebView, the PDF viewer, the file adapter, the SVG renderer, and the safe-area module in the bare app so the CLI links them on both platforms.

```sh
npm install react-native-webview@14.0.1 react-native-pdf@7.0.5 react-native-blob-util@1.2.0 react-native-safe-area-context@5.11.1 react-native-svg@15.16.0
```

After installing the SVG renderer, reinstall iOS pods and rebuild your native app. In iOS `Info.plist`, append `uaepass` and `uaepassstg` to `LSApplicationQueriesSchemes` and add your callback scheme to a `CFBundleURLTypes` entry.

```xml
<key>LSApplicationQueriesSchemes</key>
<array><string>uaepass</string><string>uaepassstg</string></array>
<key>CFBundleURLTypes</key>
<array><dict><key>CFBundleURLSchemes</key><array><string>ae.example.myapp</string></array></dict></array>
```

The SDK uses React Native Linking for iOS handoff and targets the installed UAE PASS package explicitly on Android. Use the React Native template's `SceneDelegate.scene(_:openURLContexts:)` forwarding to `RCTLinkingManager`. If your app has its own delegate, preserve that call alongside your other URL handlers. Apps without a scene delegate forward the application open-URL callback to `RCTLinkingManager`.

On Android, add this filter to the exported `singleTask` main activity in `AndroidManifest.xml`. The library manifest supplies the two UAE PASS package visibility queries.

```xml
<intent-filter>
  <action android:name="android.intent.action.VIEW" />
  <category android:name="android.intent.category.DEFAULT" />
  <category android:name="android.intent.category.BROWSABLE" />
  <data android:scheme="ae.example.myapp" android:host="success" />
  <data android:scheme="ae.example.myapp" android:host="failure" />
</intent-filter>
```

## Sign in

Mount one provider above your navigation. The client accepts `staging` or `production`, the registered client ID and redirect URI, the app-return scheme, and optional scopes. The default scope is `urn:uae:digitalid:profile:general`.

```tsx
import { Alert } from 'react-native';
import {
  UaePassClient, UaePassProvider, UaePassSignInButton, signInMessage,
} from '@alkhajeh/uaepass-react-native';

const client = new UaePassClient({
  environment: 'staging',
  clientId: 'sandbox_stage',
  redirectUri: 'https://localhost:8000',
  callbackScheme: 'ae.example.myapp',
});

export default function App() {
  return (
    <UaePassProvider>
      <UaePassSignInButton client={client} locale="en" onResult={async result => {
        if (result.type !== 'success') {
          Alert.alert('Sign in', signInMessage(result, 'en', 'My app') ?? undefined);
          return;
        }
        try {
          await exchangeOnYourBackend(result.value);
        } catch {
          Alert.alert('Sign in', 'Could not complete sign-in. Please sign in again.');
        }
      }}/>
    </UaePassProvider>
  );
}
```

Handle exchange errors inside `onResult`. The button waits for your callback to finish and re-enables itself. If the exchange fails, start a fresh authorization before retrying. For an imperative flow, `client.signIn` maps a thrown exchange error to `exchangeFailed`.

Implement `exchangeOnYourBackend` to send the grant’s `code` and `redirectUri` to your backend over HTTPS. Your server handles the rest of sign-in.

1. Exchange the code promptly and once, using the registered redirect URI and the client secret for the same UAE PASS environment.
2. Fetch the profile, enforce your service’s eligibility rules, and find the linked account using the UAE PASS `uuid`. Keep `sub` as a separate identifier.
3. Establish your app session or return a typed failure the app can display. Keep the client secret and provider tokens on the backend and exclude grants, profile data, and provider URLs from logs.

The repository includes backend SDKs for Node.js and .NET. [Node.js sign-in](../node/README.md) · [.NET sign-in](../dotnet/README.md)

Use `client.authorize({locale, signal})` for the grant or `client.signIn({locale, signal, exchangeCode})` to receive an app-owned session. Return a typed `Result<T>` from `exchangeCode`. The result union uses `{type:'success', value}`, `{type:'cancelled'}`, and `{type:'failure', reason}`. `signInMessage(result, locale, serviceProviderName)` gives localized cancellation, technical, and eligibility messages. Pass an abort signal for an imperative flow tied to a screen’s lifetime. All clients in the same JavaScript runtime share one active SDK operation. A concurrent authorization returns the `alreadyInProgress` failure.

Invalidate the host session and call `await client.logout()` to finish provider logout in the embedded browser. It returns true on a validated logout return. A dismissal, failed navigation, or busy client returns false.

## Sign a document

Authenticate the signer and have your backend create an Advanced or Qualified signing job for a specific PDF version. Retain the transaction ID and give the user a way to review that version before approval. To enable the document link in UAE PASS, set `views.document_agreement.skip_server_id` to `"false"` when creating the process. The Node SDK sets this option. [Node signing guide](../node/README.md#sign-a-pdf)

Call `openApproval` from the signing button’s handler with the approval URL and exact finish URL returned by your backend. Use the same environment and custom scheme as sign-in.

```tsx
import {
  UaePassSigningClient, UaePassSigningLaunchError,
} from '@alkhajeh/uaepass-react-native';

const signing = new UaePassSigningClient('staging');
try {
  await signing.openApproval({
    approvalUri: job.approvalUri,
    finishCallbackUri: job.finishCallbackUri,
    callbackScheme: 'ae.example.myapp',
    locale: 'ar',
  });
} catch (error) {
  if (!(error instanceof UaePassSigningLaunchError) || error.reason !== 'launchFailed') {
    throw error;
  }
}
await checkJobOnYourBackend(job.id);
```

The in-app viewer uses the approval WebView session to fetch the PDF for review. Closing the viewer returns to the same approval. The SDK removes the viewer’s temporary file when the review or approval closes.

`openApproval` resolves on a matching finish redirect or user dismissal. Check the authenticated backend for the signing outcome in either case and after a `launchFailed` error. A pending job can be reopened using the same approval URL. Invalid configuration throws `UaePassSigningLaunchError` with reason `invalidApprovalUri`, `invalidFinishCallbackUri`, or `invalidCallbackScheme`. Let the backend retrieve and verify the signed PDF and expected signer before offering the download.

## Official buttons

| Prop | Values and behavior |
| --- | --- |
| `content` on the sign-in button | `signIn` (default), `login`, `registerAccount`, `signUp`, `authorize`, or `logoOnly`. Each starts the same authorization flow. |
| `shape` | `rounded` (default), `fullyRounded`, or `squareCorners`. |
| `variant` | `white`, `whiteOutline`, or `black`. The default is `whiteOutline` in light mode and `white` in dark mode. |
| `testID` | Optional identifier forwarded to the interactive button for UI tests. |
| `locale` | Pass the app locale if the user can choose it independently of the device. The SDK defaults to the device’s locale, uses Arabic for Arabic locales, and otherwise uses English. |

`UaePassSignInButton` accepts `enabled` and disables itself through authorization and the asynchronous `onResult` handler. Supply an `onPress` handler to enable `UaePassSignDocumentButton`. Both render the official focused, pressed, and disabled artwork.

Reserve at least 190 × 60 layout points for sign-in in either language, or 220 × 60 for all text variants. With less space, sign-in and login can use logo-only artwork while retaining their localized accessible names.

The SDK draws the official English and Arabic letter outlines and fingerprint from the shared offline catalog. The npm archive includes the catalog and `vector-assets/provenance.json`, which identifies the source archives and content hashes. [Shared artwork manifest](https://github.com/Alkhajeh/UAEPass/blob/main/shared/button-artwork/manifest.json)

If you used an earlier development build, rename the artwork prop `style` to `variant` and the TypeScript type `ButtonStyle` to `ButtonVariant`.

If your app imported individual PNGs, replace each import with a button component or a static preview. Use `UaePassButtonArtwork` from the package root to display a preview. It accepts the same locale, shape, and variant options, all sign-in content choices plus `sign`, and an optional `state` of `active`, `focused`, `pressed`, or `disabled`.

```tsx
<UaePassButtonArtwork content="sign" locale="ar" variant="whiteOutline" state="focused" />
```

## Related packages

- [uaepass](https://pub.dev/packages/uaepass): UAE PASS sign-in and signing approval for Flutter on Android, iOS, and Web.
- [@alkhajeh/uaepass-server](https://www.npmjs.com/package/@alkhajeh/uaepass-server): server-side sign-in, PDF signing, and signature verification for Node.js 22+.

[All UAE PASS SDKs](https://github.com/Alkhajeh/UAEPass)

## Development

From this directory, run `npm ci`, then `npm test`, `npm run lint`, and `npm run format:check`. ESLint and Prettier check the SDK and the example together. Run `npm run typecheck` in the installed example as well. The Android CI build runs Android Lint on the SDK’s native module. `bash scripts/check-packed.sh` installs a tarball into a clean bare React Native app, checks TypeScript and native autolinking, and produces both Metro bundles. Use the Expo example for staging verification with the Node demo backend. [Example guide](example/README.md)

## License

[MIT License](https://github.com/Alkhajeh/UAEPass/blob/main/packages/react-native/LICENSE) © 2026 [Ali Alkhajeh](https://github.com/Alkhajeh)

If you build on this SDK, please consider crediting its author and maintainer, Ali Alkhajeh, and linking to the independent [UAE PASS SDKs project](https://github.com/Alkhajeh/UAEPass).

UAE PASS trademarks, logos, and official button artwork belong to their respective owners.
