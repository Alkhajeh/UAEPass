import { randomUUID } from 'node:crypto';
import {
  advancedConsentPath, advancedPhonePath, documentsPath, processesPath, qualifiedConsentPath, reviewDocumentPath, tokenPath,
  validationPath,
} from '../protocol/signing.js';
import { basicCredentials, jsonError, redirect } from '../shared/http.js';
import { pdfKey } from '../shared/pdf.js';
import { createRouter, methods } from '../shared/router.js';
import { createSigningApi } from './api.js';
import { createConsent } from './consent.js';
import { createSigningReview } from './review.js';
import { validatePdf } from './validation.js';
import type {
  BrowserSessionLookup, Handler, Job, QualifiedApprovalOutcome, SigningContext, VerificationOutcome,
} from '../types.js';

export interface SigningOptions {
  clientId: string;
  clientSecret: string;
  finishCallbackOrigins: ReadonlyMap<string, string>;
  providerOrigin: string;
  now: () => number;
  verificationOutcome: VerificationOutcome;
  qualifiedApprovalOutcome: QualifiedApprovalOutcome;
  browserSession: BrowserSessionLookup;
  startSigningLogin: Parameters<typeof createSigningReview>[0]['startSigningLogin'];
  identityOrigin: string;
}

export function createSigning({ clientId, clientSecret, finishCallbackOrigins, providerOrigin, now,
  verificationOutcome, qualifiedApprovalOutcome, browserSession, startSigningLogin, identityOrigin }: SigningOptions): Handler {
  const processes = new Map<string, Job>();

  function finish(job: Job) {
    const failure = job.status === 'failed' && job.interactionId ? { csrf_token: randomUUID() } : {};
    return redirect(job.finishCallbackUrl, { signer_process_id: job.id, status: job.status, ...failure }, undefined, 302);
  }

  // The review opens consent, and consent reports back to the review, so the review calls consent lazily.
  const review = createSigningReview({
    clientId, processes, browserSession, startSigningLogin, providerOrigin, identityOrigin, now,
    openConsent: (job, url) => consent.openConsent(job, url), finish,
  });
  const ctx: SigningContext = {
    finishCallbackOrigins, providerOrigin, now, qualifiedApprovalOutcome, browserSession,
    credentials: basicCredentials(clientId, clientSecret),
    tokens: new Map(),
    processes,
    consents: new Map(),
    qualifiedViews: new Map(),
    documents: new Map(),
    validationPdfs: new Map(),
    canAccess: (job, session): job is Job => Boolean(session && job?.review?.session === session),
    review,
  };
  const api = createSigningApi(ctx);
  const consent = createConsent(ctx);

  const routes = createRouter<Handler>([
    [tokenPath, methods(['POST'], api.signingToken)],
    [processesPath, methods(['POST'], api.createProcess)],
    [qualifiedConsentPath, methods(['GET', 'POST'], consent.qualifiedApproval)],
    [advancedConsentPath, methods(['GET', 'POST'], consent.advancedApproval)],
    [advancedPhonePath, methods(['POST'], consent.advancedApproval)],
    [reviewDocumentPath, methods(['GET'], api.reviewDocument)],
    [validationPath, (request: Request) => validatePdf(request, {
      clientId, clientSecret, verificationOutcome, lookupPdf: (pdf) => ctx.validationPdfs.get(pdfKey(pdf)),
    })],
    [new RegExp(`^${processesPath}/([A-Za-z0-9_-]+)/result$`), methods(['GET', 'HEAD'], api.processResult)],
    [new RegExp(`^${processesPath}/([A-Za-z0-9_-]+)$`), methods(['GET', 'HEAD', 'DELETE'], api.processResource)],
    [new RegExp(`^${documentsPath}/([A-Za-z0-9_-]+)(?:/([A-Za-z0-9_-]+))?$`), methods(['GET', 'HEAD'], api.documentRequest)],
  ]);

  return (request, url) => {
    const hosted = review.handle(request, url);
    if (hosted) return hosted;
    const route = routes(url.pathname);
    return route ? route.handler(request, url, ...route.params) : jsonError(404, 'unknown_route');
  };
}
