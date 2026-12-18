# UAE PASS React Native example

This Expo development build uses the local React Native SDK on iOS and Android. Expo automatically links the SDK’s WebView, PDF viewer, file adapter, and SVG renderer. Choose English or Arabic on the home screen. **Explore buttons** lets you try light and dark backgrounds, inspect interaction states, and copy a React Native snippet. **Preview sign-in outcomes** shows the localized cancellation and failure messages. Both work offline.

## Run the demo

The demo uses the [Expo SDK 59 beta](https://expo.dev/changelog/sdk-59-beta) with React Native 0.89.1. For an existing checkout, regenerate the demo’s native projects with `npx expo prebuild --clean` from the example directory after installing dependencies. Save any manual edits to the generated Android and iOS directories first.

On iOS the demo builds only `expo-dev-menu` from source as a workaround for [Expo issue #55774](https://github.com/expo/expo/issues/55774). Remove the `buildFromSource` entry in `package.json` once the precompiled module installs successfully.

Use Node.js 24.3+ on the 24.x line (as in CI), npm, and the iOS or Android native development tools. Start in the repository root.

```sh
cd packages/react-native
npm ci
npm run build
cd example
npm ci
npm run ios
# or: npm run android
```

For a connected device, use `npm run ios -- --device` or `npm run android -- --device`. Use `npm start` to reconnect an installed development build to Metro. After changing the library, rebuild it in its package directory and rerun `npm ci` in the example to refresh the installed copy. Native code or plugin changes also require a new development build. [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/)

## Sign in and sign out

Use a UAE PASS staging account. Installing the staging app on the same device enables app-to-app approval. With the staging app absent, the SDK opens the embedded sign-in flow and a second device can approve the request. Signing in with the local-backend switch off validates the callback and discards the one-time authorization code. The demo displays **Authorization complete** after validating a grant. Select **Sign out of UAE PASS** to end the embedded browser session. [UAE PASS staging apps](https://docs.uaepass.ae/resources/staging-apps) · [Create a staging account](https://docs.uaepass.ae/quick-start-guide-uae-pass-staging-environment/create-uaepass-user)

The example uses the public staging client `sandbox_stage` and the registered OAuth redirect `https://localhost:8000`. To use another registered HTTPS redirect, set `EXPO_PUBLIC_UAEPASS_REDIRECT_URI` before starting Metro. The separate app-return scheme `ae.example.uaepass.rndemo` is registered by the SDK's Expo config plugin.

## Optional staging backend

1. Start the Node or ASP.NET Core staging server on port 8787 with `UAEPASS_REDIRECT_URI` set to the exact OAuth redirect used by the app. [Node staging server](../../node/example/README.md) · [ASP.NET Core staging server](../../dotnet/example/README.md#flutter-backend)
2. The development build calls `http://127.0.0.1:8787`. The iOS Simulator uses the Mac's loopback. For an Android emulator or USB-connected device, run `adb reverse tcp:8787 tcp:8787`. On a physical iPhone, loopback refers to the phone, so the optional backend flow requires a device-side tunnel to the Mac. The standalone authorization flow only needs a staging account.
3. Enable **Use local backend** on the home screen of the development build. Signing in now sends `POST /auth/uaepass` with JSON `{"code":"…"}`. HTTP 200 with `{"ok":true}` confirms the server exchanged the code and fetched the profile. The app displays **Backend exchange complete**. Start a fresh sign-in after an exchange failure.

## Sign and review a document

1. Enable the local backend and select **Sign a document**. Choose Qualified (default) or Advanced and tap the branded signing button. Each new transaction starts a fresh authorization and keeps its selected language and level when reopened. The sample PDF and its visible signature labels are in English.
2. Open the PDF link in UAE PASS, review the sample, close the viewer, and approve or cancel. Qualified signing requires an SOP3 account with its qualified certificate. Advanced signing requires an eligible SOP2 or SOP3 account and advanced certificate.
3. After the approval window closes, the example fetches the result from the authenticated backend. For a pending transaction, **Return to UAE PASS** reopens the same approval and **Check signing result** refreshes its status. Keep the signing screen open and the staging server running to retain the short-lived transaction. A retry after a lost request reuses the credential and omits the previously submitted code.
4. After the backend verifies the signature and signer, select **View signed PDF** to preview the file, or **Save or share PDF** to use the native share sheet. Android preview opens an installed PDF reader. Leaving the signing screen removes the cached preview file. Returning to the signing screen starts a new transaction.

The backend owns the signing credentials, provider result checks and verified file. The app keeps the transaction ID and bearer credential in memory for the existing `/signing/app/transactions/` routes. The server expires the transaction. [SDK integration guide](../README.md)
