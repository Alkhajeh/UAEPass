# UAE PASS for Node.js

An independently maintained, server-side TypeScript SDK for UAE PASS sign-in, facial transaction confirmation, PDF signing, and signature verification. Requires Node.js 22 or later and ES module imports.

[Sign in](#sign-in) · [Face verification](#face-verification) · [Sign a PDF](#sign-a-pdf) · [Verify an existing PDF](#verify-an-existing-pdf)

## Install and configure

```sh
npm install @alkhajeh/uaepass-server
```

Set `environment` explicitly on each client. Use `'staging'` for testing and `'production'` for live integrations. The SDK selects the matching UAE PASS endpoints. Supply the `clientId` and `clientSecret` issued for that environment and handle the callback routes in your application.

| Client | Credentials | Additional configuration |
| --- | --- | --- |
| `createUaePassClient()` | Sign-in | `redirectUri`, where UAE PASS returns the OAuth authorization code |
| `createUaePassFaceVerificationClient()` | Facial transaction confirmation | `redirectUri` registered for face verification |
| `createUaePassSigningClient()` | Document signing | `finishCallbackUrl`, where UAE PASS returns when hosted signing ends, and optional `maxUploadPdfBytes` (default 10 MiB) |
| `createUaePassSigningValidationClient()` | Long-term validation and verification | Common client configuration above |

Use HTTPS for production callbacks. Staging also accepts HTTP on `localhost`. Signing and validation can share credentials when UAE PASS enables both services for them. [UAE PASS onboarding](https://docs.uaepass.ae/getting-onboarded-with-uae-pass/onboarding-process-for-uae-pass-service-providers/initiation-phase)

## Sign in

Start UAE PASS authorization in your application. When the callback arrives, validate and consume its OAuth state before sending the code to the SDK. Use the exact registered redirect URI from the authorization request. [UAE PASS authorization guide](https://docs.uaepass.ae/feature-guides/authentication/web-application/1.-obtaining-the-oauth2-access-code)

```ts
import { createUaePassClient } from '@alkhajeh/uaepass-server';

const auth = createUaePassClient({
  environment: 'staging',
  clientId: config.clientId,
  clientSecret: config.clientSecret,
  redirectUri: config.redirectUri,
});

const profile = await auth.getUserInfoFromCode(validatedCode);
```

Use the returned profile to link the UAE PASS user to your application account. UAE PASS recommends `uuid` for account linking. Available profile fields depend on the account and approved scopes. [UAE PASS account linking](https://docs.uaepass.ae/feature-guides/authentication/user-linking)

To manage the exchange and profile fetch separately, use `exchangeAuthorizationCode(code)` followed by `getUserInfo(accessToken)`. If the profile fetch fails, you can retry it with the valid token. Start a fresh authorization if the code expires or its exchange times out.

If your app uses the [Flutter SDK](https://pub.dev/packages/uaepass), it returns the one-time code for your backend to exchange here. Use the same registered redirect URI.

## Face verification

Use [facial transaction confirmation](https://docs.uaepass.ae/facial-biometric-transactions-confirmation) after standard UAE PASS sign-in. Configure the dedicated face client ID and its exact registered redirect URI for staging or production. The SDK rejects the public sign-in client `sandbox_stage`. [Staging requires enrolled users](https://docs.uaepass.ae/facial-biometric-transactions-confirmation/steps-to-integrate).

Keep the dedicated face client secret on the server.

```ts
import { createUaePassFaceVerificationClient } from '@alkhajeh/uaepass-server';

const face = createUaePassFaceVerificationClient({
  environment: 'production',
  clientId: config.faceClientId,
  clientSecret: config.faceClientSecret,
  redirectUri: config.faceRedirectUri,
});

await face.verify({ code: validatedFaceCode, expectedIdn: session.verifiedIdn });
```

An invalid expected IDN raises `TypeError` before exchange. Handle `UaePassError` as for sign-in. Identity errors have operation `userinfo` and code `missing_idn`, `invalid_idn` or `identity_mismatch`.

Use the IDN saved by your backend during the user's original UAE PASS sign-in. Validate the application session and bind the pending action to that user. After OAuth state validation, exchange the fresh face code once. The original login access token is unnecessary. Your application manages session expiry and any required reauthentication.

The method completes without returning a profile or token. Accept only the original, unchanged action and consume its approval once. Reject cancellation, expiry and all failures. Never take the expected IDN from the incoming request or log codes, IDs, tokens or request URLs.

Both IDNs must match the compact `784XXXXXXXXXXXX` or hyphenated `784-XXXX-XXXXXXX-X` format with decimal digits. The SDK compares the digits. Visitors without an IDN are unsupported. [UAE PASS recommends checking both `sub` and Emirates ID](https://docs.uaepass.ae/facial-biometric-transactions-confirmation/generic-implementation-guidelines). This method compares only IDN. Confirm this policy and fresh facial enforcement with UAE PASS for your registration. A matching profile by itself cannot prove a face check occurred.

## Sign a PDF

Authenticate the signer through UAE PASS, check eligibility for the selected signature level, and let them review the exact version of the PDF they will sign. Use the identity mapping approved by UAE PASS to bind the expected signer to the transaction. [UAE PASS signing guide](https://docs.uaepass.ae/feature-guides/signature-integration-guide/digital-signature-single-document/signing-guide)

1. Call `createProcess()`, then open the returned `approvalUrl`.
2. After the approval return, call `getProcessResult()`. Once the result is `finished`, call `downloadSignedPdf()` and `finalizeSignedPdf()`.
3. Save the verified PDF, then call `deleteProcess()` to remove the provider copy.

In a Flutter app, use `openApproval()` to launch the signing flow. See the [Flutter signing guide](https://github.com/Alkhajeh/UAEPass/blob/main/packages/flutter/README.md#document-signing) for callback handling and result verification.

### Start signing

Pass the source PDF as a `Uint8Array` (`documentBytes` below). Create one signing client for the transaction. On its first operation it obtains a service access token using the configured signing credentials. It reuses that token in memory and renews it as needed. If another server instance resumes the transaction, create a fresh client with the same configuration and use the saved process and document IDs.

`createProcess()` accepts original PDFs up to **10 MiB** by default. Set `maxUploadPdfBytes` on `createUaePassSigningClient()` to change this limit, up to **20 MiB** (`20 * 1024 * 1024` bytes). This leaves room for the signature and the Base64 encoding used by the UAE PASS LTV and verification APIs.

```ts
import { createUaePassSigningClient } from '@alkhajeh/uaepass-server';

const signing = createUaePassSigningClient({
  environment: 'staging',
  clientId: config.signingClientId,
  clientSecret: config.signingClientSecret,
  finishCallbackUrl: config.finishCallbackUrl,
});

const signatureFieldName = 'Sign1';
const { processId, documentId, approvalUrl } = await signing.createProcess({
  pdf: documentBytes,
  filename: 'agreement.pdf',
  signatureField: { name: signatureFieldName },
});
```

Before opening `approvalUrl`, save `processId`, `documentId`, and `signatureFieldName` with the authenticated account, expected signer, and document version in your application's transaction store.

### After approval

Load the transaction associated with the authenticated account and correlate the browser callback's `signer_process_id` with the saved process ID. For mobile, use the finish URL as the cue to check the saved transaction through your backend.

`getProcessResult()` returns a `status` typed as `UaePassSigningStatus`.

| Status | What to do |
| --- | --- |
| `'finished'` | Download and finalize the signed PDF. |
| `'canceled'`, `'failed'`, `'failed_documents'` | End the signing attempt and report the outcome. |

If the result is temporarily unavailable, keep the transaction so you can check again.

```ts
import { createUaePassSigningValidationClient } from '@alkhajeh/uaepass-server';

const validation = createUaePassSigningValidationClient({
  environment: 'staging',
  clientId: config.validationClientId,
  clientSecret: config.validationClientSecret,
});

const { status } = await signing.getProcessResult(transaction.processId);

if (status === 'finished') {
  const signedPdf = await signing.downloadSignedPdf(transaction.documentId);
  const { pdf: finalPdf } = await validation.finalizeSignedPdf(signedPdf, {
    expectedSignatureFieldName: transaction.signatureFieldName,
    matchSigner: (signerSubject) =>
      matchesExpectedSigner(signerSubject, transaction.expectedSigner),
  });

  await saveVerifiedPdf(transaction, finalPdf);
  await signing.deleteProcess(transaction.processId);
}
```

`finalizeSignedPdf()` applies long-term validation (LTV), verifies the updated bytes, checks the signature field, and calls your `matchesExpectedSigner` function with the certificate subject. Your matcher returns `true` only when the subject matches the expected signer under your approved identity mapping. The result contains the verified PDF bytes and signature evidence. [LTV API](https://docs.uaepass.ae/feature-guides/signature-integration-guide/digital-signature-single-document/signing-guide/untitled/ltv-configuration/integration-web-services)

`saveVerifiedPdf()` represents storage in your application. Persist the verified bytes before deleting the provider copy. If deletion fails, retry it separately. Check that the requesting account can access the stored PDF before serving it.

### Signing options

- **`locale`** accepts `'en'` (default) or `'ar'` for the UAE PASS hosted document review and approval screens. The SDK sends `en_US` or `ar_AE`, respectively. The visible PDF stamp uses the configured `signatureField.appearance` preset.
- **`signatureLevel`** accepts `UaePassSignatureLevel.Qualified` (default) or `UaePassSignatureLevel.Advanced`. Qualified requires an SOP3 account with a qualified certificate. Advanced requires an eligible SOP2 or SOP3 account with an advanced certificate and a signing client authorized for Advanced. [UAE PASS signing scenarios](https://docs.uaepass.ae/guidelines/use-cases/standard-digital-signature-scenarios-for-service-provider-use-cases)
- **`signatureField.name`** is required. Save it with the transaction so you can verify the signature field during finalization.
- **`signatureField.location`** is optional. Set `page` to a one-based page number or `'last'` and supply `rectangle: { x, y, width, height }` in PDF coordinates. Omit `location` to let UAE PASS place the signature. [UAE PASS signer process options](https://docs.uaepass.ae/feature-guides/signature-integration-guide/digital-signature-single-document/signing-guide/untitled/2.-creating-the-document-signature-process)
- **`signatureField.appearance`** is optional. Choose `UaePassSignatureAppearance.DateTimeOnly`, `UaePassSignatureAppearance.SignerAndDateTime`, or `UaePassSignatureAppearance.Hidden`. `Hidden` requests an empty visual appearance while preserving the digital signature. Omit `appearance` to use the UAE PASS default.

## Verify an existing PDF

Use `verifySignedPdf()` on a PDF that already carries one UAE PASS signature. The method takes PDF bytes and returns the verified signature field name and, when available, the certificate subject. [UAE PASS verification API](https://docs.uaepass.ae/feature-guides/signature-integration-guide/digital-signature-single-document/verification-api-integration)

```ts
import { readFile } from 'node:fs/promises';
import { createUaePassSigningValidationClient } from '@alkhajeh/uaepass-server';

const validation = createUaePassSigningValidationClient({
  environment: 'staging',
  clientId: config.validationClientId,
  clientSecret: config.validationClientSecret,
});

const pdf = await readFile('already-signed.pdf');
const { signatureFieldName, signerSubject } = await validation.verifySignedPdf(pdf);
```

If you expect a particular signer, require the returned subject to match that identity before accepting the PDF.

## Errors and limits

- The upload limit applies to the original PDF only. The SDK buffers up to **32 MiB** for the signed PDF download and **48 MiB** for the full LTV response, including Base64 and SOAP overhead. LTV and verification accept PDFs up to **36 MiB**, which covers every PDF the SDK can return from either response.
- Handle `UaePassError` for sign-in and face verification, `UaePassSigningError` for signing, and `UaePassSigningValidationError` for validation. All three extend `UaePassBaseError`, so one `instanceof UaePassBaseError` check catches any of them. Use `code` and `operation` to distinguish a rejected signature or signer mismatch from a service timeout. Provider errors may include an HTTP `status`.
- After a signing token is rejected, the client retries result, download, and delete requests once with a fresh token. The client sends each process creation request only once. A token acquisition failure (`operation === 'token'`) happens before the upload. If the upload itself times out (`operation === 'create'`), reconcile the attempt with UAE PASS before creating another process.
- For resumable finalization, call `applyLongTermValidation()` and persist its output. Verify those exact bytes with `verifySignedPdf()` and check the expected signature field and signer before accepting the PDF.
- Keep credentials and tokens on the server. Keep authorization codes, secrets, tokens, profile data, certificate subjects, and PDF bytes out of logs.

## Staging demo

[Run the staging demo](https://github.com/Alkhajeh/UAEPass/blob/main/packages/node/example/README.md)

## Related packages

- [uaepass](https://pub.dev/packages/uaepass): UAE PASS sign-in and signing approval for Flutter on Android, iOS, and Web.

[All UAE PASS SDKs](https://github.com/Alkhajeh/UAEPass)

## License

[MIT License](https://github.com/Alkhajeh/UAEPass/blob/main/packages/node/LICENSE) © 2026 [Ali Alkhajeh](https://github.com/Alkhajeh)

If you build on this SDK, please consider crediting its author and maintainer, Ali Alkhajeh, and linking to the independent [UAE PASS SDKs project](https://github.com/Alkhajeh/UAEPass).
