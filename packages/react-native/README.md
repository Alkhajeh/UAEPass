# UAE PASS for React Native

An independently maintained React Native SDK for UAE PASS sign-in, facial transaction confirmation, logout, and single-document PDF signing approval on Android and iOS. It includes the official English and Arabic buttons and supports Expo development builds and bare React Native apps.

The app opens UAE PASS or the embedded sign-in page and receives a one-time authorization code. Your backend exchanges the code and establishes an app session. For signing, your backend starts the transaction and verifies the signed PDF, and your app opens the approval screen.

```tsx
import {
  UaePassProvider, UaePassSignInButton,
  type Grant, type Result, type UaePassClient,
} from '@alkhajeh/uaepass-react-native';

export function SignInApp({ client, onResult }: {
  client: UaePassClient;
  onResult: (result: Result<Grant>) => Promise<void>;
}) {
  return (
    <UaePassProvider>
      <UaePassSignInButton client={client} onResult={onResult} />
    </UaePassProvider>
  );
}
```

[Expo setup](#expo-setup) · [Bare React Native setup](#bare-react-native-setup) · [Sign in](#sign-in) · [Face verification](#face-verification) · [Document signing](#document-signing) · [Button options](#button-options)

## Requirements

- The SDK supports React `>=19.3.0 <20` and React Native `^0.88.1 || ^0.89.1`. The bare app targets Android API 24+ and iOS 15.1+. The Expo SDK 59 beta example uses React Native 0.89.1 and targets iOS 16.4+.
- A UAE PASS mobile client ID and the exact **HTTPS redirect URI** registered for that client. Use the same URI and UAE PASS environment in the app and backend.
- A separate **callback scheme** to reopen your app during handoff from the installed UAE PASS app. Choose a unique lowercase scheme based on your app ID. The examples use `ae.example.myapp`. Use the same scheme in your native setup and client configuration.

## Expo setup

### 1. Install the SDK and native peers

Run these commands in your Expo app directory. Expo selects compatible versions of the shared WebView and SVG renderer. The SDK expects `react-native-webview@^14.0.1` and `react-native-svg@^15.16.0`.

```sh
npm install @alkhajeh/uaepass-react-native
npx expo install react-native-webview react-native-svg
```

### 2. Register the callback and rebuild

Add the SDK’s config plugin to the `plugins` array in your app configuration. It registers your callback scheme on Android and iOS and adds the UAE PASS app query schemes on iOS.

```json
{
  "expo": {
    "plugins": [
      ["@alkhajeh/uaepass-react-native", {"callbackScheme": "ae.example.myapp"}]
    ]
  }
}
```

This SDK requires a development build with its native modules. For a local build, apply the plugin with Expo Prebuild, then build for your target platform.

```sh
npx expo prebuild
npx expo run:android
# or: npx expo run:ios
```

Continue with [Sign in](#sign-in).

## Bare React Native setup

### 1. Install the SDK and native dependencies

Declare the following packages directly in your app so the React Native Community CLI can autolink the SDK, WebView, PDF viewer, file adapter, safe-area module, and SVG renderer. These are the versions used by the bare integration check.

```sh
npm install @alkhajeh/uaepass-react-native react-native-webview@14.0.1 react-native-pdf@7.0.5 react-native-blob-util@1.2.0 react-native-safe-area-context@5.11.1 react-native-svg@15.16.2
```

### 2. Register the callback on each platform

#### Android

Add this filter to the exported `singleTask` main activity in `AndroidManifest.xml`. The library manifest supplies the two UAE PASS package visibility queries.

```xml
<intent-filter>
  <action android:name="android.intent.action.VIEW" />
  <category android:name="android.intent.category.DEFAULT" />
  <category android:name="android.intent.category.BROWSABLE" />
  <data android:scheme="ae.example.myapp" android:host="success" />
  <data android:scheme="ae.example.myapp" android:host="failure" />
</intent-filter>
```

#### iOS

In your app's `Info.plist`, append `uaepass` and `uaepassstg` to `LSApplicationQueriesSchemes` and add your callback scheme to `CFBundleURLTypes`.

```xml
<key>LSApplicationQueriesSchemes</key>
<array><string>uaepass</string><string>uaepassstg</string></array>
<key>CFBundleURLTypes</key>
<array><dict><key>CFBundleURLSchemes</key><array><string>ae.example.myapp</string></array></dict></array>
```

The SDK uses React Native Linking for iOS handoff and targets the installed UAE PASS package explicitly on Android. Use the React Native template's `SceneDelegate.scene(_:openURLContexts:)` forwarding to `RCTLinkingManager`. If your app has its own delegate, preserve that call alongside your other URL handlers. Apps without a scene delegate forward the application open-URL callback to `RCTLinkingManager`.

Install the iOS pods after adding the dependencies, then rebuild the native app for the target platform. Continue with [Sign in](#sign-in).

## Sign in

### Add the button and handle the result

Create one client and mount one `UaePassProvider` above your navigation. Replace the client ID and redirect URI below with the values registered for your app. Use the callback scheme from your Expo or bare setup.

```tsx
import { Alert } from 'react-native';
import {
  UaePassClient, UaePassProvider, UaePassSignInButton, signInMessage,
} from '@alkhajeh/uaepass-react-native';

const client = new UaePassClient({
  environment: 'staging',
  clientId: 'your-client-id',
  redirectUri: 'https://service.example/uaepass/callback',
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

Handle exchange errors inside `onResult`. The button waits for your callback to finish and re-enables itself. If the exchange fails, start a fresh authorization before retrying.

### Complete sign-in on your backend

Implement `exchangeOnYourBackend` to send the grant’s `code` and `redirectUri` to your backend over HTTPS. Your server handles the rest of sign-in.

1. Exchange the code promptly and once, using the registered redirect URI and the client secret for the same UAE PASS environment.
2. Fetch the profile, enforce your service’s eligibility rules, and find the linked account using the UAE PASS `uuid`. Keep `sub` as a separate identifier.
3. Establish your app session or return a typed failure the app can display. Keep the client secret and provider tokens on the backend and exclude grants, profile data, and provider URLs from logs.

The repository includes backend SDKs for Node.js and .NET. [Node.js sign-in](../node/README.md#sign-in) · [.NET sign-in](../dotnet/README.md#sign-in)

### Sign out

Invalidate the host session and call `await client.logout()` to finish provider logout in the embedded browser. It returns true on a validated logout return. A dismissal, failed navigation, or busy client returns false.

## Face verification

Use [facial transaction confirmation](https://docs.uaepass.ae/facial-biometric-transactions-confirmation) after standard UAE PASS sign-in. Configure the dedicated face client ID and its exact registered redirect URI for staging or production. The SDK rejects the public sign-in client `sandbox_stage`. [Staging requires enrolled users](https://docs.uaepass.ae/facial-biometric-transactions-confirmation/steps-to-integrate).

Use the same `UaePassProvider` and mobile callback scheme as sign-in.

```ts
import { UaePassFaceVerificationClient } from '@alkhajeh/uaepass-react-native';

const face = new UaePassFaceVerificationClient({
  environment: 'production',
  clientId: faceClientId,
  redirectUri: faceRedirectUri,
  callbackScheme: 'com.example.yourapp',
});
const result = await face.verify({
  idn: signedInIdn,
  exchangeCode: verifyOnBackend,
});
```

For manual exchange, call `face.authorize({ idn: signedInIdn })` to obtain the one-time grant. Both methods accept `locale` and an abort `signal`.

Supply the signed-in user's verified Emirates ID in compact or hyphenated form. The SDK sends the 15 digits as `username`. Keep authorization URLs out of logs and analytics. Accounts without an Emirates ID, including visitors, are unsupported.

Implement `verifyOnBackend` with the same callback signature as sign-in. Send the grant's code promptly to your authenticated backend. Return success only after the backend verifies the code with the dedicated credentials and matches the IDN from its own records. UAE PASS enforces the facial challenge through the registration. The app cannot infer it from a code alone.

Handle cancellation and failure as you would for sign-in. An invalid IDN returns `authorizationFailed` before navigation. Stop the action on any unsuccessful result and never fall back to ordinary login for confirmation.

## Document signing

Authenticate the signer and have your backend create an Advanced or Qualified signing job for a specific PDF version. Retain the transaction ID and give the user a way to review that version before approval. To enable the document link in UAE PASS, set `views.document_agreement.skip_server_id` to `"false"` when creating the process. The Node SDK sets this option. [Node signing guide](../node/README.md#sign-a-pdf)

### Open approval

Call `openSigningApproval(job)` from the signing button’s `onPress` handler. Supply the approval URL and exact finish URL returned by your backend. Use the same environment and custom scheme as sign-in.

```tsx
import {
  UaePassSigningClient, UaePassSigningLaunchError,
} from '@alkhajeh/uaepass-react-native';

const signing = new UaePassSigningClient('staging');

async function openSigningApproval(job: { id: string; approvalUri: string; finishCallbackUri: string }) {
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
}
```

The in-app viewer uses the approval WebView session to fetch the PDF for review. Closing the viewer returns to the same approval. The SDK removes the viewer’s temporary file when the review or approval closes.

### Check the result

`openApproval` resolves on a matching finish redirect or user dismissal. Check the authenticated backend for the signing outcome in either case and after a `launchFailed` error. A pending job can be reopened using the same approval URL. Invalid configuration throws `UaePassSigningLaunchError` with reason `invalidApprovalUri`, `invalidFinishCallbackUri`, or `invalidCallbackScheme`. Let the backend retrieve and verify the signed PDF and expected signer before offering the download.

## Button options

| Prop | Values and behavior |
| --- | --- |
| `content` on the sign-in button | `signIn` (default), `login`, `registerAccount`, `signUp`, `authorize`, or `logoOnly`. Each starts the same authorization flow. |
| `shape` | `rounded` (default), `fullyRounded`, or `squareCorners`. |
| `variant` | `white`, `whiteOutline`, or `black`. The default is `whiteOutline` in light mode and `white` in dark mode. |
| `testID` | Optional identifier forwarded to the interactive button for UI tests. |
| `locale` | Pass the app locale if the user can choose it independently of the device. The SDK defaults to the device’s locale, uses Arabic for Arabic locales, and otherwise uses English. |

`UaePassSignInButton` accepts `enabled` and disables itself through authorization and the asynchronous `onResult` handler. Supply an `onPress` handler to enable `UaePassSignDocumentButton`. Both render the official focused, pressed, and disabled artwork.

Reserve at least 190 × 60 layout points for sign-in in either language, or 220 × 60 for all text variants. With less space, sign-in and login can use logo-only artwork while retaining their localized accessible names.

For a static preview, render `UaePassButtonArtwork` from the package root. It accepts the same locale, shape, and variant options, all sign-in content choices plus `sign`, and an optional `state` of `active`, `focused`, `pressed`, or `disabled`.

```tsx
<UaePassButtonArtwork content="sign" locale="ar" variant="whiteOutline" state="focused" />
```

## Optional configuration

- **Programmatic authorization.** Call `client.authorize({locale, signal})` to receive a typed grant, cancellation, or failure. To exchange the grant for an app session, use `client.signIn({locale, signal, exchangeCode})` and return a `Result<T>` from your exchange callback. A thrown exchange error becomes `exchangeFailed`.
- **Cancellation and concurrency.** Pass an abort signal to cancel an imperative operation when its screen closes. All clients in one JavaScript runtime share one active SDK operation. A concurrent authorization returns `alreadyInProgress`.
- **Environment, scopes, and messages.** Choose `staging` or `production` in the client configuration. The default scope is `urn:uae:digitalid:profile:general`. Pass `scopes` if your approved integration requires different scopes. Use `signInMessage(result, locale, serviceProviderName)` for localized cancellation, failure, and eligibility messages.

## Example app

Run the Expo example to try staging sign-in and PDF signing, preview localized sign-in outcomes offline, and explore the English and Arabic buttons. [Example app instructions](example/README.md)

## Related packages

- [uaepass](https://pub.dev/packages/uaepass): UAE PASS sign-in and signing approval for Flutter on Android, iOS, and Web.
- [@alkhajeh/uaepass-server](https://www.npmjs.com/package/@alkhajeh/uaepass-server): server-side sign-in, PDF signing, and signature verification for Node.js 22+.

[All UAE PASS SDKs](https://github.com/Alkhajeh/UAEPass)

## License

[MIT License](https://github.com/Alkhajeh/UAEPass/blob/main/packages/react-native/LICENSE) © 2026 [Ali Alkhajeh](https://github.com/Alkhajeh)

If you build on this SDK, please consider crediting its author and maintainer, Ali Alkhajeh, and linking to the independent [UAE PASS SDKs project](https://github.com/Alkhajeh/UAEPass).

UAE PASS trademarks, logos, and official button artwork belong to their respective owners.
