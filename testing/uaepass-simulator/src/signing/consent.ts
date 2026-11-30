import { randomUUID } from 'node:crypto';
import {
  advancedConsentPath, advancedPhonePath, authorizeButton, cancelButton, denyButton, hiddenPassword, phoneApprovalLifetimeMs,
  pollButton, pollFields, qualifiedConsentPath, qualifiedForm, signaturePolicy, simulatorSigningPassword, viewStateField,
  visiblePassword, waitingForm,
} from '../protocol/signing.js';
import { jsonError, lookup, mediaType, redirect, singleValue } from '../shared/http.js';
import { pdfKey, simulatedPdf } from '../shared/pdf.js';
import { html } from '../ui/html.js';
import { hiddenFields, page } from '../ui/page.js';
import { simulatedPhone } from '../ui/phone.js';
import {
  type ConsentJob, hasConsent, type Job, type Persona, type SignatureEvidence, type SigningContext, type StartedJob,
} from '../types.js';
import { advancedFields, pollResponse, pollScript } from './advanced-poll.js';

// Signature consent: the Qualified and Advanced approval pages, the simulated phone's
// decision, and the simulated signature that a successful approval produces.

const consentText = {
  'en-US': {
    language: 'en', advanced: 'Advanced signature', qualified: 'Qualified signature', title: 'Authorize signature',
    instructions: 'Approve signing on the simulated phone', request: 'Signing request', waiting: 'Waiting for approval',
    unavailable: 'This signing request is no longer available.',
    rejected: 'The signing password was rejected. Try again.', cancelLabel: 'Cancel request', cancelValue: 'Cancel',
    authorizeValue: 'Authorize', password: 'Signing password', passwordHint: 'Use the simulator password',
  },
  'ar-AE': {
    language: 'ar', advanced: 'توقيع متقدم', qualified: 'توقيع مؤهل', title: 'تفويض التوقيع',
    instructions: 'وافق على التوقيع على الهاتف المحاكى', request: 'طلب توقيع', waiting: 'بانتظار الموافقة',
    unavailable: 'طلب التوقيع هذا لم يعد متاحًا.',
    rejected: 'تعذّر التحقق من كلمة مرور التوقيع. حاول مرة أخرى.', cancelLabel: 'إلغاء', cancelValue: 'إلغاء',
    authorizeValue: 'إرسال', password: 'كلمة مرور التوقيع', passwordHint: 'استخدم كلمة مرور المحاكي',
  },
};

function consentPath(job: Job) {
  return job.level === 'qualified' ? qualifiedConsentPath : advancedConsentPath;
}

export function createConsent(ctx: SigningContext) {
  const {
    now, qualifiedApprovalOutcome, browserSession, canAccess, consents, qualifiedViews, validationPdfs,
  } = ctx;

  function startConsent(job: StartedJob): ConsentJob {
    const opened = Object.assign(job, { interactionId: randomUUID(), viewState: randomUUID() });
    if (opened.level === 'advanced') {
      opened.phoneExpiresAt = now() + phoneApprovalLifetimeMs;
    } else {
      qualifiedViews.set(opened.viewState, opened);
    }
    consents.set(opened.interactionId, opened);
    return opened;
  }

  function openConsent(job: StartedJob, url: URL) {
    const opened = hasConsent(job) ? job : startConsent(job);
    return redirect(new URL(consentPath(opened), url), { iid: opened.interactionId }, undefined, 302);
  }

  function signatureConsent(job: ConsentJob) {
    const advanced = job.level === 'advanced';
    const copy = consentText[job.locale];
    if (!advanced) {
      const fields = hiddenFields({ [qualifiedForm]: qualifiedForm, [viewStateField]: job.viewState, [hiddenPassword]: '' });
      const script = `
document.getElementById('${qualifiedForm}').addEventListener('formdata', ({ formData }) => {
  if (formData.has('${denyButton}')) {
    formData.set('${visiblePassword}', '');
    return;
  }
  formData.set('${hiddenPassword}', formData.get('${visiblePassword}') ?? '');
  formData.delete('${visiblePassword}');
});`;
      const response = page(copy.title, html`<p>${copy.qualified} · <bdi>${job.filename}</bdi></p>
<form id="${qualifiedForm}" method="post" action="${qualifiedConsentPath}">
  ${fields}
  ${job.qualifiedRejected ? html`<p role="alert">${copy.rejected}</p>` : ''}
  <label for="${visiblePassword}">${copy.password}</label>
  <input id="${visiblePassword}" name="${visiblePassword}" class="signing-password-input" type="password"
    autocomplete="off" aria-describedby="signing-password-hint" required>
  <p id="signing-password-hint">${copy.passwordHint} <code>${simulatorSigningPassword}</code>.</p>
  <div class="actions">
    <button id="${authorizeButton}" name="${authorizeButton}" value="${copy.authorizeValue}">${copy.authorizeValue}</button>
    <button id="${denyButton}" name="${denyButton}" value="${copy.cancelValue}" formnovalidate>${copy.cancelLabel}</button>
  </div>
</form>`, job.appOrigin, 'standard', {
        language: copy.language, script,
        // Staging omits CSP here so the finish callback can redirect to the frontend's origin.
        includeContentSecurityPolicy: false,
      });
      response.headers.set('Content-Type', 'text/html;charset=UTF-8');
      return response;
    }
    const phone = simulatedPhone(copy.request, job.filename, 'sign', {
      formAction: advancedPhonePath, requireAgreement: true, language: copy.language,
    });
    return page(copy.title, html`<form id="${waitingForm}" class="approval-panel" method="post" action="${advancedConsentPath}">
  ${hiddenFields(advancedFields(job))}
  <section class="request-details" aria-labelledby="request-heading">
    <p class="request-from">${copy.advanced}</p>
    <h2 id="request-heading">${copy.instructions}</h2>
    <p class="pending-status" role="status" data-unavailable-message="${copy.unavailable}"><span class="waiting-indicator" aria-hidden="true"></span>${copy.waiting}</p>
  </section>
  ${phone}
  <button class="cancel-request" name="${cancelButton}" value="${copy.cancelValue}" formnovalidate>${copy.cancelLabel}</button>
  <button id="${pollButton}" name="${pollButton}" value="" hidden formnovalidate></button>
</form>`, job.appOrigin, 'approval', { language: copy.language, script: pollScript, connectToSelf: true });
  }

  function signDocument(job: Job, persona: Persona) {
    // Only personas with an Emirates ID have signing levels, so the last check never fails for the fixtures.
    const signerIdn = persona.profile.idn;
    if (!job.hasCrossReference || job.policy !== signaturePolicy || !job.level || !persona.signingLevels.includes(job.level) ||
        !signerIdn) {
      job.status = 'failed';
      return;
    }
    job.status = 'finished';
    const signedPdf = simulatedPdf('signed', job.id);
    job.signedPdf = signedPdf;
    const evidence: SignatureEvidence = {
      field: job.field,
      signerLabel: persona.label,
      signerIdn,
      signedAt: new Date(now()).toISOString(),
      signedPdf,
      finalizedPdf: simulatedPdf('finalized', job.id),
    };
    // Verification accepts the previously returned bytes after provider process cleanup.
    validationPdfs.set(pdfKey(evidence.signedPdf), evidence);
    validationPdfs.set(pdfKey(evidence.finalizedPdf), evidence);
  }

  async function advancedApproval(request: Request, url: URL) {
    // The phone path only accepts POST, so a GET here is for the consent page.
    if (request.method === 'GET') return consentPage(request, url);
    if (mediaType(request) !== 'application/x-www-form-urlencoded') {
      return jsonError(415, 'invalid_request');
    }
    const form = await request.formData();
    const session = browserSession(request);
    const job = lookup(consents, singleValue(form, 'iid'));
    if (job?.level !== 'advanced' || !session || !canAccess(job, session)) return jsonError(404, 'unknown_process');
    if (job.status !== 'pending') return jsonError(409, 'already_decided');
    if (singleValue(form, waitingForm) !== waitingForm || singleValue(form, viewStateField) !== job.viewState) {
      return jsonError(400, 'invalid_request');
    }
    const expired = job.phoneExpiresAt !== undefined && now() >= job.phoneExpiresAt;
    const outcome = job.phoneDecision ?? (expired ? 'expired' : undefined);

    if (url.pathname === advancedPhonePath) {
      const decision = singleValue(form, 'decision');
      if (outcome || (decision !== 'sign' && decision !== 'decline') ||
          (decision === 'sign' && singleValue(form, 'phone_agreement') !== 'accepted')) {
        return jsonError(400, 'invalid_request');
      }
      job.phoneDecision = decision;
      return redirect(new URL(advancedConsentPath, url), { iid: job.interactionId });
    }
    if (singleValue(form, 'javax.faces.partial.ajax') === 'true') {
      if (Object.entries(pollFields).some(([key, value]) => singleValue(form, key) !== value)) {
        return jsonError(400, 'invalid_request');
      }
      return pollResponse(Boolean(outcome));
    }

    const cancel = singleValue(form, cancelButton) === consentText[job.locale].cancelValue;
    const resume = form.getAll(pollButton).length === 1;
    if (cancel === resume || (resume && !outcome)) return jsonError(400, 'invalid_request');
    if (!cancel && outcome === 'sign' && !ctx.review.canReturn(job)) {
      return jsonError(409, 'already_decided');
    }
    if (cancel || outcome !== 'sign') {
      job.status = 'canceled';
      return ctx.review.completeConsent(job, url, 'access_denied');
    }
    signDocument(job, session.persona);
    return ctx.review.completeConsent(job, url);
  }

  function consentPage(request: Request, url: URL) {
    const job = lookup(consents, singleValue(url.searchParams, 'iid'));
    if (!canAccess(job, browserSession(request))) return jsonError(404, 'unknown_process');
    if (url.pathname !== consentPath(job)) return jsonError(404, 'unknown_process');
    if (job.status !== 'pending') return jsonError(409, 'already_decided');
    return signatureConsent(job);
  }

  async function qualifiedApproval(request: Request, url: URL) {
    if (request.method === 'GET') return consentPage(request, url);
    if (mediaType(request) !== 'application/x-www-form-urlencoded') {
      return jsonError(415, 'invalid_request');
    }
    const form = await request.formData();
    const session = browserSession(request);
    const job = lookup(qualifiedViews, singleValue(form, viewStateField));
    if (url.search || !session || !canAccess(job, session)) return jsonError(404, 'unknown_process');
    if (job.status !== 'pending') return jsonError(409, 'already_decided');
    const copy = consentText[job.locale];
    const cancel = singleValue(form, denyButton) === copy.cancelValue;
    const sign = singleValue(form, authorizeButton) === copy.authorizeValue;
    if (cancel === sign || singleValue(form, qualifiedForm) !== qualifiedForm ||
        [...form].length !== (cancel ? 5 : 4) || form.getAll(hiddenPassword).length !== 1 ||
        (cancel && (form.get(hiddenPassword) !== '' || form.getAll(visiblePassword).length !== 1 ||
          form.get(visiblePassword) !== ''))) {
      return jsonError(400, 'invalid_request');
    }
    if (cancel) {
      job.status = 'canceled';
      return ctx.review.completeConsent(job, url, 'access_denied');
    }
    if (form.get(hiddenPassword) !== simulatorSigningPassword ||
        (qualifiedApprovalOutcome === 'reject-once' && !job.qualifiedRejected)) {
      // A retry must come from the new consent form. An in-flight duplicate cannot approve.
      job.qualifiedRejected = true;
      qualifiedViews.delete(job.viewState);
      job.viewState = randomUUID();
      qualifiedViews.set(job.viewState, job);
      return signatureConsent(job);
    }
    if (!ctx.review.canReturn(job)) return jsonError(409, 'signing_in_progress');
    signDocument(job, session.persona);
    return ctx.review.completeConsent(job, url);
  }

  return { openConsent, advancedApproval, qualifiedApproval };
}
