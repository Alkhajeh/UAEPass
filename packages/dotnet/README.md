# UAE PASS for .NET

An independently maintained .NET 10 server library for UAE PASS sign-in, facial transaction confirmation, single-document PDF signing, and signature verification. The SDK calls UAE PASS directly using the .NET runtime libraries.

[Sign in](#sign-in) · [Face verification](#face-verification) · [Sign a PDF](#sign-a-pdf) · [Verify an existing PDF](#verify-an-existing-pdf)

## Install and configure

For a source checkout, run the following commands from `packages/dotnet`. Replace the project path with your backend project. The second command installs the local NuGet package.

```sh
dotnet pack src/Alkhajeh.UaePass.Server -c Release -o artifacts
dotnet add /path/to/Backend.csproj package Alkhajeh.UaePass.Server --version 0.1.0 --source "$(pwd)/artifacts"
```

Select `UaePassEnvironment.Staging` or `UaePassEnvironment.Production` on each client and configure the credentials for that environment on the server. Use HTTPS for production callbacks. Staging also accepts HTTP on localhost.

## Sign in

Validate and consume the OAuth state at the callback before exchanging the authorization code. Use the exact registered redirect URI from the authorization request.

```csharp
using Alkhajeh.UaePass.Server;

var auth = new UaePassClient(new UaePassConfig(
    UaePassEnvironment.Staging, clientId, clientSecret, registeredRedirectUri));

var profile = await auth.GetUserInfoFromCodeAsync(validatedCode, cancellationToken);
```

Use `profile.Uuid` for account linking under your approved integration. `profile.Sub` is a distinct claim. Profile fields depend on account type and scope. The case-sensitive `Claims` dictionary retains additional fields. The host owns eligibility checks, account linking, and the application session. [UAE PASS account linking](https://docs.uaepass.ae/feature-guides/authentication/user-linking)

To retry profile lookup independently, call `ExchangeAuthorizationCodeAsync` once, retain the server-side access token, and call `GetUserInfoAsync`. Start fresh authorization when the exchange times out or the code expires.

If your app uses the [Flutter SDK](https://pub.dev/packages/uaepass), it returns the one-time code for your backend to exchange here. Use the same registered redirect URI.

## Face verification

Use [facial transaction confirmation](https://docs.uaepass.ae/facial-biometric-transactions-confirmation) after standard UAE PASS sign-in. Configure the dedicated face client ID and its exact registered redirect URI for staging or production. The SDK rejects the public sign-in client `sandbox_stage`. [Staging requires enrolled users](https://docs.uaepass.ae/facial-biometric-transactions-confirmation/steps-to-integrate).

Keep the dedicated face client secret on the server.

```csharp
var face = new UaePassFaceVerificationClient(new UaePassConfig(
    UaePassEnvironment.Production, faceClientId, faceClientSecret, faceRedirectUri));

await face.VerifyAsync(validatedFaceCode, session.VerifiedIdn, cancellationToken);
```

An invalid expected IDN raises `ArgumentException` before exchange. Handle `UaePassException` as for sign-in. Identity errors have operation `userinfo` and code `missing_idn`, `invalid_idn` or `identity_mismatch`.

Use the IDN saved by your backend during the user's original UAE PASS sign-in. Validate the application session and bind the pending action to that user. After OAuth state validation, exchange the fresh face code once. The original login access token is unnecessary. Your application manages session expiry and any required reauthentication.

The method completes without returning a profile or token. Accept only the original, unchanged action and consume its approval once. Reject cancellation, expiry and all failures. Never take the expected IDN from the incoming request or log codes, IDs, tokens or request URLs.

Both IDNs must match the compact `784XXXXXXXXXXXX` or hyphenated `784-XXXX-XXXXXXX-X` format with decimal digits. The SDK compares the digits. Visitors without an IDN are unsupported. [UAE PASS recommends checking both `sub` and Emirates ID](https://docs.uaepass.ae/facial-biometric-transactions-confirmation/generic-implementation-guidelines). This method compares only IDN. Confirm this policy and fresh facial enforcement with UAE PASS for your registration. A matching profile by itself cannot prove a face check occurred.

## Sign a PDF

Authenticate the signer, check their eligibility for the signature level, and show them the exact document to sign. In a Flutter app, `openApproval()` opens the approval URL and returns the user to your app. [Flutter signing guide](https://github.com/Alkhajeh/UAEPass/blob/main/packages/flutter/README.md#document-signing)

### Start signing

Create a signing client for the transaction with signing credentials and the registered finish callback URL.

```csharp
var signing = new UaePassSigningClient(new UaePassSigningConfig(
    environment, signingClientId, signingSecret, finishCallbackUrl));
var validation = new UaePassSigningValidationClient(new UaePassSigningValidationConfig(
    environment, signingClientId, signingSecret));

var field = new UaePassSignatureField("Sign1");
var job = await signing.CreateProcessAsync(new UaePassCreateSigningProcessInput(
    originalPdf, "agreement.pdf", field), cancellationToken);
```

Save the process ID, document ID, expected field name, document version, and expected signer with the authenticated account before opening `job.ApprovalUrl`.

### After approval

Correlate the finish callback's `signer_process_id` with the stored transaction. Retrieve the result from the provider. A new client configured with the same credentials can resume the transaction on another server.

```csharp
var result = await signing.GetProcessResultAsync(job.ProcessId, cancellationToken);
if (result.Status == UaePassSigningStatus.Finished)
{
    var signedPdf = await signing.DownloadSignedPdfAsync(job.DocumentId, cancellationToken);
    var verified = await validation.FinalizeSignedPdfAsync(signedPdf,
        new UaePassFinalizeSignedPdfOptions(field.Name,
            (subject, ct) => MatchesExpectedSignerAsync(subject, expectedSigner, ct)),
        cancellationToken);
    await StoreVerifiedPdfAsync(verified.Pdf, cancellationToken);
    await signing.DeleteProcessAsync(job.ProcessId, cancellationToken);
}
```

Supply a matcher returning `ValueTask<bool>` that binds the certificate subject to the authenticated signer under your approved identity mapping. Supply your own durable storage. Finalization applies long-term validation (LTV), verifies the updated bytes, checks the field name, and requires a successful signer match. On success, `verified.Signature.SignerSubject` is the matched, non-nullable `string`. If cleanup fails after storage succeeds, retry deletion independently. A canceled or failed result ends the attempt. Keep the transaction when the result is temporarily unavailable.

To run the finalization steps separately, call `ApplyLongTermValidationAsync`, persist its output, then verify those exact bytes with `VerifySignedPdfAsync` and check the expected signature field and signer. [Provider signing guide](https://docs.uaepass.ae/feature-guides/signature-integration-guide/digital-signature-single-document/signing-guide)

### Signing options

| Signing option | Behavior |
| --- | --- |
| Signature level | Qualified by default. Advanced requires an eligible signer and an authorized signing client. |
| Locale | English (`"en"`) or Arabic (`"ar"`) for the hosted signing screens. |
| Signature field | Supply the field name. Optionally set a rectangle on a one-based page or use a null page for the last page. Appearance presets are DateTimeOnly, SignerAndDateTime, and Hidden. |

## Verify an existing PDF

For a PDF that already carries one UAE PASS signature, pass its bytes to `VerifySignedPdfAsync` using credentials enabled for verification.

```csharp
var validation = new UaePassSigningValidationClient(new UaePassSigningValidationConfig(
    environment, validationClientId, validationSecret));
var pdf = await File.ReadAllBytesAsync("already-signed.pdf", cancellationToken);
var signature = await validation.VerifySignedPdfAsync(pdf, cancellationToken);
```

The result contains `signature.SignatureFieldName` and, when available, `signature.SignerSubject`. If your transaction requires a particular field and signer, require both to match before accepting the PDF.

## Errors and limits

The upload limit defaults to 10 MiB and can be configured up to 20 MiB. The SDK caps signed downloads at 32 MiB, validation input at 36 MiB, and full LTV responses at 48 MiB.

Catch `UaePassException` for sign-in, `UaePassSigningException` for signing, or `UaePassSigningValidationException` for LTV and verification. Each derives from `UaePassBaseException` and exposes a sanitized `Code`, `Operation`, and optional HTTP `Status`. Caller cancellation raises `OperationCanceledException`.

After a rejected signing token, the SDK renews the token and retries a result, download, or deletion once. It sends each creation request once. If an upload times out, reconcile the attempt with UAE PASS before submitting again. Keep secrets, codes, tokens, profiles, certificate subjects, and PDF bytes out of logs.

## Staging demo

[Run the staging demo](https://github.com/Alkhajeh/UAEPass/blob/main/packages/dotnet/example/README.md)

## Related packages

- [uaepass](https://pub.dev/packages/uaepass): UAE PASS sign-in and signing approval for Flutter on Android, iOS, and Web.
- [@alkhajeh/uaepass-server](https://www.npmjs.com/package/@alkhajeh/uaepass-server): server-side sign-in, PDF signing, and signature verification for Node.js 22+.

[All UAE PASS SDKs](https://github.com/Alkhajeh/UAEPass)

## License

[MIT License](https://github.com/Alkhajeh/UAEPass/blob/main/packages/dotnet/LICENSE) © 2026 [Ali Alkhajeh](https://github.com/Alkhajeh)

If you build on this SDK, please consider crediting its author and maintainer, Ali Alkhajeh, and linking to the independent [UAE PASS SDKs project](https://github.com/Alkhajeh/UAEPass).
