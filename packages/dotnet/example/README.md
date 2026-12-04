# ASP.NET Core staging demo

Run `dotnet run --project example` from the .NET package directory with .NET 10 installed. The demo listens on IPv4 loopback port 8787. Run one staging backend at a time, since the Node and .NET examples use the same port and callbacks.

## Browser signing

Open [the local signing page](http://localhost:8787/signing). Choose English or العربية, sign in with an eligible SOP3 staging account, review the sample PDF, and approve Qualified signing in UAE PASS. After the return, download the verified PDF. You can resume the hosted request or check its result from the same browser session. Cancellation allows a fresh signing attempt.

The example uses the published `sandbox_stage` credentials and the standard staging endpoints. Set `UAEPASS_CLIENT_ID` and `UAEPASS_CLIENT_SECRET` to override sign-in credentials, and `UAEPASS_SIGNING_CLIENT_ID` and `UAEPASS_SIGNING_CLIENT_SECRET` for signing and validation. It always uses `http://localhost:8787/signing/auth/callback` for browser sign-in and `http://localhost:8787/signing/finish` for the signing return. [UAE PASS staging credentials](https://docs.uaepass.ae/quick-start-guide-uae-pass-staging-environment/testing-credentials-for-poc)

The browser must support `Secure` cookies on HTTP localhost. Both the sign-in and authenticated cookies use `Secure`, `HttpOnly` and `SameSite=Lax`. If the callback cannot find the session, use a browser that supports this localhost exception. Keep the registered callback unchanged. Production hosts must use HTTPS.

## Flutter backend

Set `UAEPASS_REDIRECT_URI` in your shell to the exact registered redirect URI used by Flutter (default `https://localhost:8000`), then start the demo. For the local Flutter web server use `http://localhost:8000`. Use the existing Flutter example's backend configuration. The exchange endpoint is `POST http://127.0.0.1:8787/auth/uaepass`. It accepts a JSON object containing a string `code` and returns only a JSON boolean success flag named `ok`. [Flutter demo setup](../../flutter/example/README.md#optional-backend-exchange)

The same listener supports the Flutter example's Qualified and Advanced signing flows in either language. Flutter supplies a fresh code for each transaction and an expiring transaction bearer credential. A web approval redirects back to Flutter on localhost port 8000 for the authenticated result check. [Flutter signing setup](../../flutter/example/README.md#sign-a-sample-document)

Failed or ineligible authorizations immediately release their signing slot. Start again with a fresh authorization code. The demo remembers hashes of the last 1,024 submitted signing codes in memory to reject recent retries. UAE PASS enforces single use across restarts and older attempts.

## Staging data

The server keeps temporary in-memory session state, checks the signing certificate's serial-number attribute against the signed-in staging Emirates ID, and saves a verified PDF in a private temporary directory before deleting the provider copy. A session expires after an hour. Restarting the server ends all sessions. Framework HTTP request logging is disabled because OAuth callback URLs can contain authorization codes. Production hosts supply persistent, access-controlled storage and their provider-approved signer identity mapping.
