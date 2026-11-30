# UAE PASS Simulator

This unofficial simulator runs UAE PASS sign-in and single-document signing on localhost with synthetic accounts and a simulated phone. For supported flows and known differences from staging, see the [staging coverage tracker](PARITY.md).

## Standalone browser playground

From the repository root, run these commands with Node.js 22 or newer.

```sh
cd testing/uaepass-simulator
npm ci
npm start
```

Open `http://localhost:8789/playground` in your browser, or select **Open playground** from the simulator home page at `http://localhost:8789/`. The home page shows the active synthetic credentials and callback URLs for your app.

1. Choose a test account and select **Login**. On **Approve Login Request**, use the simulated phone to approve or decline, or select **Cancel Request**.
2. In **Document signing**, choose a signing level, review the sample PDF, accept the agreement, and select **Continue**.
3. For Advanced signing, select **I agree to sign** on the simulated phone to enable **Approve**. For Qualified signing, enter the synthetic password `simulator-signing` on the browser page and select **Authorize**. Either request can be canceled.
4. After approval, download the verified simulated PDF. Select **Sign out** to return to the account picker.

The server listens on loopback. Set a different port with `npm start -- --port 8790`. Stop it with Ctrl+C to clear its in-memory state.

### Test accounts

| Account | Playground capabilities |
| --- | --- |
| SOP1 Basic | Sign-in |
| SOP2 Advanced | Sign-in and Advanced signing |
| SOP3 Qualified | Sign-in and Qualified or Advanced signing |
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
| Logout | `http://localhost:8910/signed-out` |
| Signing completion | `http://localhost:8910/signing/returned` |

### Use a custom registration

Copy [registration.example.json](registration.example.json) to `registration.json` in this folder. Update the synthetic client credentials and exact callback URLs for your app in the `auth` and `signing` sections, then start the simulator.

```sh
npm start -- --port 8789 --config registration.json
```

Point the application at `http://localhost:8789`. The playground remains available on the same instance and uses the same synthetic sign-in and signing credentials. The simulator automatically includes the playground's callback URLs alongside the app URLs in `registration.json` and matches each callback exactly.

An application's signing link opens the simulator sign-in flow when the browser has no active provider session. After account approval on the simulated phone, the browser resumes the original signing job at document review. Qualified and Advanced signing then use their own approval steps.

For browser sign-in, use `acr_values=urn:safelayer:tws:policies:authentication:level:low`. The playground and registered apps wait five minutes for browser approval by default. To use a shorter wait, set `auth.browserWaitSeconds` in the registration to a whole number from `1` to `300`.

## Run the tests

```sh
npm test
```

The contract, standalone HTTP, and unit tests run locally with synthetic fixtures. Both `npm start` and `npm test` build the simulator first. [Test suites](test)

### Check that a refactor keeps behavior

Record provider traffic before the refactor, then compare it afterward.

```sh
npm run traffic:record
# make the change
npm run traffic:compare
```

The comparison normalizes generated values and reports the first changed line. Recordings stay in the ignored `.traffic` directory.
