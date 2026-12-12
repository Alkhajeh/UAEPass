# UAE PASS Simulator staging coverage

## Current status

Browser sign-in and single-job Advanced and Qualified signing have been verified against the public staging sandbox with an enrolled Android SOP3 citizen account. The simulator also offers four other synthetic personas. [Run the simulator](README.md)

| Feature | Verified on staging | Simulator coverage and limits |
| --- | --- | --- |
| Sign-in and logout | Browser and Android app approval and cancellation, code exchange, citizen SOP3 UserInfo, SSO, and logout. The embedded-browser fallback worked on Android and iOS. | Simulated phone and five personas. Installed iPhone handoff, the other four UserInfo profiles, and flows requiring dedicated client registrations still need staging evidence. |
| Face verification | Dedicated face credentials and an enrolled staging account have not been tested. | A separate OAuth client requires a fresh simulated decision for the requested synthetic IDN. Both ACRs use the same English or Arabic phone page. Approval, failure, cancellation and timeout are local behaviors. No camera, liveness check, enrollment or native handoff is simulated. |
| Document review | At both signing levels, a fresh browser session prompted sign-in and then returned to the original document. Canceling sign-in left the job pending for retry. | Supports upload, review, callbacks, result lookup, and cleanup for one PDF per job. Following the signing identity link in completed job metadata is unverified. |
| Advanced signing | Phone approval and decline, browser cancellation, five-minute timeout, and English and Arabic flows. | The simulated phone lets the tester make the decision. |
| Qualified signing | Browser password approval, rejection and retry, and cancellation in the tested flows. A successful single-job callback carried the submitted job ID and matched the stored result. | Uses a synthetic signing password. A local regression test verifies callback ownership for overlapping jobs. |
| PDF download and verification | Download and SOAP Update and Verify for both signing levels, including approved, canceled, and selected damaged documents. | Uses synthetic signature and certificate data for testing client behavior. |

## Simulator defaults and differences

- **Callbacks.** The playground and one configured app share credentials, with separate pairs for sign-in, optional face verification and signing. Callbacks must match a registered URL exactly. The public sandbox accepts caller-chosen URLs.
- **Sessions and expiry.** Browser approval, phone approval, and OpenID consent default to five minutes. Browser SSO expires after 15 minutes of inactivity. Approving consent after SSO expiry requires fresh sign-in. The logout confirmation cookie lasts 30 minutes, and finished sign-in transactions are retained for one hour. These are simulator settings.
- **OpenID.** Token results are deterministic, and Unicode `state` and `nonce` are preserved. Staging occasionally returned a token error or rejected a Unicode value in the sampled requests.
- **Interrupted signing.** The original task link can recover a Qualified job interrupted before the first return redirect once the five-minute navigation window expires. Interrupting a later redirect can produce `409 already_decided` when reopening the task link. [Signing recovery tests](test/contract/signing-review.test.ts)

## Resume here

The simulator distinguishes overlapping jobs with the review token on internal browser redirects. In the tested two-tab case, following the older tab’s expired redirect stops locally. The newer tab completes normally, and reopening the older job’s task link delivers its own callback. The exact staging screen, redirect, and any error value for the older tab remain unverified. Confirm those details before adding SDK expectations. [Signing review tests](test/contract/signing-review.test.ts)

The contract tests cover individual provider requests and responses. The standalone tests exercise localhost and app callbacks. [Contract tests](test/contract) · [Standalone tests](test/standalone.test.ts)
