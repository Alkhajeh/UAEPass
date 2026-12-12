# UAE PASS Simulator

This unofficial simulator runs UAE PASS sign-in, face verification and single-document signing on localhost with synthetic accounts and a simulated phone. For supported flows and known differences from staging, see the [staging coverage tracker](PARITY.md).

## Standalone browser playground

From the repository root, run these commands with Node.js 22 or newer.

```sh
cd testing/uaepass-simulator
npm ci
npm start
```

Open `http://localhost:8789/playground` in your browser, or select **Open playground** from the simulator home page at `http://localhost:8789/`. The home page shows the active synthetic credentials and callback URLs for your app.

1. Choose a test account and select **Login**. On **Approve Login Request**, use the simulated phone to approve or decline, or select **Cancel Request**.
2. For SOP2 Advanced or SOP3 Qualified, select **Verify face**. Choose **Approve**, **Fail** or **Cancel** on the simulated phone. The result appears on the playground without changing the signed-in account or any signing request.
3. In **Document signing**, choose a signing level, review the sample PDF, accept the agreement, and select **Continue**.
4. For Advanced signing, select **I agree to sign** on the simulated phone to enable **Approve**. For Qualified signing, enter the synthetic password `simulator-signing` on the browser page and select **Authorize**. Either request can be canceled.
5. After approval, download the verified simulated PDF. Select **Sign out** to return to the account picker.

The server listens on loopback. Set a different port with `npm start -- --port 8790`. Stop it with Ctrl+C to clear its in-memory state.

### Test accounts

| Account | Playground capabilities |
| --- | --- |
| SOP1 Basic | Sign-in |
| SOP2 Advanced | Sign-in, face verification and Advanced signing |
| SOP3 Qualified | Sign-in, face verification and Qualified or Advanced signing |
| SOP1 Visitor | Sign-in with a basic visitor profile |
| SOP3 Visitor | Sign-in with optional `profileType` and `unifiedID` claims when requested |

Choose **Unregistered account** to see the login error for an unknown identifier, then select a test account to retry. In Qualified signing, an incorrect password leaves the job pending. Use the following option to simulate a first-attempt rejection with the correct password.

```sh
npm start -- --qualified-approval reject-once
```

## Standalone HTTP provider for other clients

Use a client that can point its provider requests at localhost. The Flutter and Node SDKs in this branch still use their staging and production endpoints.

The default `npm start` uses [registration.example.json](registration.example.json). Use the synthetic credentials shown on the home page and serve these callback routes in your app.

| Callback | Default URL |
| --- | --- |
| Sign-in | `http://localhost:8910/login/returned` |
| Face verification | `http://localhost:8910/face/returned` |
| Logout | `http://localhost:8910/signed-out` |
| Signing completion | `http://localhost:8910/signing/returned` |

### Use a custom registration

Copy [registration.example.json](registration.example.json) to `registration.json` in this folder. Update the synthetic client credentials and exact callback URLs for your app in `auth`, `signing` and optionally `faceVerification`. Omit `faceVerification` to disable it. Then start the simulator.

```sh
npm start -- --port 8789 --config registration.json
```

Point the application at `http://localhost:8789`. The playground remains available on the same instance and shares the configured synthetic clients. The simulator automatically includes the playground's callback URLs alongside the app URLs in `registration.json` and matches each callback exactly.

An application's signing link opens the simulator sign-in flow when the browser has no active provider session. After account approval on the simulated phone, the browser resumes the original signing job at document review. Qualified and Advanced signing then use their own approval steps.

For browser sign-in, use `acr_values=urn:safelayer:tws:policies:authentication:level:low`. The playground and registered apps wait five minutes for browser approval by default. To use a shorter wait, set `auth.browserWaitSeconds` in the registration to a whole number from `1` to `300`.

### Simulate a face check

Use the separate `faceVerification` client ID and callback with the usual `/idshub/authorize` code flow. Send fresh `state`, the general profile scope, the browser or mobile `acr_values`, and the synthetic Emirates ID as `username`. The [fixtures](fixtures/personas.json) include SOP2 (`784190000000002`) and SOP3 (`784190000000003`). Use compact digits or `784-XXXX-XXXXXXX-X`. Set `ui_locales=ar` for Arabic. Both flows show the simulated phone.

The simulator always asks for a fresh decision, even with browser SSO. It needs no previous access token or provider session. On approval, validate the callback state and exchange the single-use code with the face client's HTTP Basic credentials and exact redirect URI. Compare the IDN from UserInfo with the one held by your backend. The playground uses its signed-in account for this comparison. Face verification is independent of PDF signing.

Cancellation returns `access_denied` and failure returns `verification_failed`. Approval expires after `auth.browserWaitSeconds`. For one hour after expiry, the first submission returns `verification_expired` to the registered callback. Later submissions return HTTP 400. These are local test outcomes. The simulator uses no camera, biometric data or enrollment service.

## Run the tests

```sh
npm test
```

The contract, standalone HTTP, and unit tests run locally with synthetic fixtures. Both `npm start` and `npm test` build the simulator first. [Test suites](test)

After building the simulator, run the backend HTTP tests from the repository root with Node.js 22+ and .NET 10. The Node integration test runs separately so ordinary SDK tests require no simulator.

```sh
(cd packages/node && npm ci && npm run test:simulator)
(cd packages/dotnet && dotnet test -c Release --filter FullyQualifiedName~SimulatorTests)
```

### Check that a refactor keeps behavior

Record provider traffic before the refactor, then compare it afterward.

```sh
npm run traffic:record
# make the change
npm run traffic:compare
```

The comparison normalizes generated values and reports the first changed line. Recordings stay in the ignored `.traffic` directory.
