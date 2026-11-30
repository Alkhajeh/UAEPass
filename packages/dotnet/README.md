# UAE PASS for .NET

An independently maintained .NET 10 server library for UAE PASS sign-in, single-document PDF signing, and signature verification. The SDK calls UAE PASS directly using the .NET runtime libraries.

## Install

For a source checkout, run the following commands from `packages/dotnet`. Replace the project path with your backend project. The second command installs the local NuGet package.

```sh
dotnet pack src/Alkhajeh.UaePass.Server -c Release -o artifacts
dotnet add /path/to/Backend.csproj package Alkhajeh.UaePass.Server --version 0.1.0 --source "$(pwd)/artifacts"
```

## Exchange a code for a profile

Select `Staging` or `Production` explicitly. Configure the credentials for that environment on the server. Validate and consume the OAuth state at the callback and use the exact redirect URI from the authorization request. Production requires HTTPS. Staging also accepts HTTP on localhost.

```csharp
using Alkhajeh.UaePass.Server;

var auth = new UaePassClient(new UaePassConfig(
    UaePassEnvironment.Staging, clientId, clientSecret, registeredRedirectUri));

var profile = await auth.GetUserInfoFromCodeAsync(validatedCode, cancellationToken);
```

Use `profile.Uuid` for account linking under your approved integration. `profile.Sub` is a distinct claim. Profile fields depend on account type and scope. The case-sensitive `Claims` dictionary retains additional fields. The host owns eligibility checks, account linking, and the application session. [UAE PASS account linking](https://docs.uaepass.ae/feature-guides/authentication/user-linking)

To retry profile lookup independently, call `ExchangeAuthorizationCodeAsync` once, retain the server-side access token, and call `GetUserInfoAsync`. Start fresh authorization when the exchange times out or the code expires.

## Sign and verify a PDF

Authenticate the signer, check their eligibility for the signature level, and show them the exact document to sign. Create a signing client for the transaction with signing credentials and the registered finish callback URL.

```csharp
var signing = new UaePassSigningClient(new UaePassSigningConfig(
    environment, signingClientId, signingSecret, finishCallbackUrl));
var validation = new UaePassSigningValidationClient(new UaePassSigningValidationConfig(
    environment, signingClientId, signingSecret));

var field = new UaePassSignatureField("Sign1");
var job = await signing.CreateProcessAsync(new UaePassCreateSigningProcessInput(
    originalPdf, "agreement.pdf", field), cancellationToken);
```

Save the process ID, document ID, expected field name, document version, and expected signer with the authenticated account before opening `job.ApprovalUrl`. Correlate the finish callback's `signer_process_id` with the stored transaction. Retrieve the result from the provider. A new client configured with the same credentials can resume the transaction on another server.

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

| Signing option | Behavior |
| --- | --- |
| Signature level | Qualified by default. Advanced requires an eligible signer and an authorized signing client. |
| Locale | English (`"en"`) or Arabic (`"ar"`) for the hosted signing screens. |
| Signature field | Supply the field name. Optionally set a rectangle on a one-based page or use a null page for the last page. Appearance presets are DateTimeOnly, SignerAndDateTime, and Hidden. |
| Size limits | Upload defaults to 10 MiB and can be configured up to 20 MiB. The SDK caps signed downloads at 32 MiB, validation input at 36 MiB, and full LTV responses at 48 MiB. |

To separate finalization steps, use `ApplyLongTermValidationAsync`, persist its output, then verify those exact bytes with `VerifySignedPdfAsync`. Standalone verification returns the field name and the signer subject when available. Check them against the stored transaction before accepting the document. [Provider signing guide](https://docs.uaepass.ae/feature-guides/signature-integration-guide/digital-signature-single-document/signing-guide)

## Handle failures

Catch `UaePassException` for sign-in, `UaePassSigningException` for signing, or `UaePassSigningValidationException` for LTV and verification. Each derives from `UaePassBaseException` and exposes a sanitized `Code`, `Operation`, and optional HTTP `Status`. Caller cancellation raises `OperationCanceledException`.

After a rejected signing token, the SDK renews the token and retries a result, download, or deletion once. It sends each creation request once. If an upload times out, reconcile the attempt with UAE PASS before submitting again. Keep secrets, codes, tokens, profiles, certificate subjects, and PDF bytes out of logs.

## Run the demo and checks

The ASP.NET Core staging demo includes standalone English and Arabic browser signing and the backend routes used by the Flutter example. [Demo setup](https://github.com/Alkhajeh/UAEPass/tree/main/packages/dotnet/example)

Run the following commands from `packages/dotnet`. The HTTP integration tests use the repository's synthetic provider, which requires Node.js 22 or later. The SDK, NuGet consumer, and staging demo run on .NET alone.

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
