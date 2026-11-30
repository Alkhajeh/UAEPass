import { Buffer } from 'node:buffer';
import { randomBytes, randomUUID } from 'node:crypto';
import syntheticSigning from '../../fixtures/openid-synthetic-signing.json' with { type: 'json' };
import {
  clientChallenge, documentsPath, pendingResultError, processesPath, rejectedBearerChallenge, reviewPath, signingChallenge,
  signIdentitiesPath, signingProcess, signingScope, signingTokenLifetimeSeconds,
} from '../protocol/signing.js';
import { basicCredentials, jsonError, mediaType, singleValue } from '../shared/http.js';
import { prop } from '../shared/json.js';
import { hasPdfCrossReference, pdfKey, simulatedPdf } from '../shared/pdf.js';
import type { Job, SigningContext, SigningLevel } from '../types.js';

// The signing REST API: client tokens, process upload, process and document resources,
// and the original PDF the review page links to.

const signingIdAlphabet = '0123456789abcdefghijklmnopqrstuv';

function signingId(length = 32) {
  return Array.from(randomBytes(length), (byte) => signingIdAlphabet[byte & 31]).join('');
}

function missingUploadPart(part: [string, string | File] | undefined, expected: string) {
  return Response.json({ error: 'MimeParseException', ...(part && { error_details: { found: part[0], expected } }) },
    { status: 400 });
}

export function createSigningApi(ctx: SigningContext) {
  const {
    finishCallbackOrigins, providerOrigin, now, credentials, browserSession, canAccess,
    tokens, processes, consents, qualifiedViews, documents, validationPdfs,
  } = ctx;

  function tokenResponse(body: Record<string, unknown>, status = 200, challenge?: string) {
    return Response.json(body, { status, headers: {
      'Content-Type': status === 200 ? 'application/json;charset=UTF-8' : 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      Expires: new Date(now()).toUTCString(),
      ...(challenge && { 'WWW-Authenticate': challenge }),
    } });
  }

  async function signingToken(request: Request, url: URL) {
    const contentType = request.headers.get('Content-Type');
    const authorization = request.headers.get('Authorization');
    if (!contentType && !authorization) return tokenResponse({ error: 'NullPointerException' }, 500);
    const form = contentType?.split(';')[0] === 'application/x-www-form-urlencoded'
      ? await request.formData()
      : new URLSearchParams();
    const postedId = singleValue(form, 'client_id');
    const postedSecret = singleValue(form, 'client_secret');
    const provided = authorization ?? (postedId && postedSecret ? basicCredentials(postedId, postedSecret) : undefined);
    if (provided !== credentials) {
      return tokenResponse({ error: 'invalid_client', error_description: provided ? 'unregisteredClient' : 'noCredentials' },
        401, clientChallenge);
    }
    const parameter = (name: string) => singleValue(url.searchParams.has(name) ? url.searchParams : form, name);
    if (parameter('grant_type') !== 'client_credentials') return tokenResponse({ error: 'unsupported_grant_type' }, 400);
    if (parameter('scope') !== signingScope) return tokenResponse({ error: 'invalid_scope' }, 400);

    const token = randomUUID();
    const issuedAt = now();
    for (const [issuedToken, expiresAt] of tokens) {
      if (expiresAt <= issuedAt) tokens.delete(issuedToken);
    }
    tokens.set(token, issuedAt + signingTokenLifetimeSeconds * 1000);
    return tokenResponse({ access_token: token, token_type: 'Bearer', expires_in: signingTokenLifetimeSeconds, scope: signingScope });
  }

  function bearerFailure(request: Request) {
    const authorization = request.headers.get('Authorization') ?? '';
    const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
    const expiresAt = token === undefined ? undefined : tokens.get(token);
    if (expiresAt !== undefined && expiresAt > now()) return undefined;
    const challenge = /^Bearer(?:\s|$)/i.test(authorization) ? rejectedBearerChallenge : signingChallenge;
    return new Response(null, { status: 401, headers: { 'WWW-Authenticate': challenge } });
  }

  async function createProcess(request: Request) {
    const unauthorized = bearerFailure(request);
    if (unauthorized) return unauthorized;
    if (mediaType(request) !== 'multipart/form-data') {
      return jsonError(415, 'NotSupportedException');
    }
    let processPart: [string, string | File] | undefined;
    let documentPart: [string, string | File] | undefined;
    try {
      [processPart, documentPart] = await request.formData();
    } catch {
      return missingUploadPart(undefined, 'process');
    }
    if (processPart?.[0] !== 'process') return missingUploadPart(processPart, 'process');
    if (documentPart?.[0] !== 'document') return missingUploadPart(documentPart, 'document');

    // Untrusted JSON. Each field is checked below, in the order staging reports its errors.
    let metadata: unknown;
    try {
      const source = processPart[1];
      metadata = JSON.parse(source instanceof File ? await source.text() : source);
    } catch {
      return jsonError(400, 'JsonParseException');
    }
    const document = documentPart[1];
    if (prop(metadata, 'process_type') !== signingProcess || !(document instanceof File)) return jsonError(400, 'BadRequestException');
    const callback = prop(metadata, 'finish_callback_url');
    if (callback == null) {
      return Response.json({ error: 'ModelValidationException', error_details: { finish_callback_url: 'may not be null' } },
        { status: 400 });
    }
    const appOrigin = typeof callback === 'string' ? finishCallbackOrigins.get(callback) : undefined;
    if (typeof callback !== 'string' || appOrigin === undefined) return jsonError(400, 'invalid_request');

    const labelList = prop(metadata, 'labels');
    const labels: unknown[] = Array.isArray(labelList) ? labelList : [];
    const firstLabel = labels[0];
    const [identity, channel, requestedLevel]: unknown[] = Array.isArray(firstLabel) ? firstLabel : [];
    const level: SigningLevel | undefined = identity === 'digitalid' && channel === 'server' &&
      (requestedLevel === 'qualified' || requestedLevel === 'advanced') ? requestedLevel : undefined;
    const signer = prop(metadata, 'signer');
    if (!signer || typeof signer !== 'object' || Array.isArray(signer)) return jsonError(400, 'InvalidSignerInfo');
    const policy = prop(signer, 'signature_policy_id');
    if (policy == null) return jsonError(400, 'SignaturePolicyNotFoundException');
    const parameters = prop(signer, 'parameters');
    const field = prop(prop(parameters, 'signature_field'), 'name') ?? 'Sign1';
    const signatureType = prop(parameters, 'type');
    if (typeof policy !== 'string' ||
        (signatureType !== undefined && signatureType !== 'pades-baseline') ||
        typeof field !== 'string' || !field) {
      return jsonError(400, 'BadRequestException', 'signer');
    }
    const originalPdf = Buffer.from(await document.arrayBuffer());

    const id = signingId();
    const documentId = signingId();
    const locale = prop(prop(metadata, 'ui_locales'), '0') === 'ar_AE' ? 'ar-AE' : 'en-US';
    const job: Job = { id, documentId, documentSignerId: signingId(), taskId: randomUUID(), identityId: signingId(26),
      finishCallbackUrl: callback, appOrigin,
      level, hasLabels: labels.length > 0, field, parameters,
      filename: document.name, originalPdf, locale, status: 'pending',
      policy, hasCrossReference: hasPdfCrossReference(originalPdf) };
    processes.set(id, job);
    documents.set(documentId, job);
    const process = processMetadata(job);
    return Response.json(process, { status: 201, headers: { Location: process.self } });
  }

  function processMetadata(job: Job) {
    const { id, documentId, taskId, status, identityId, level } = job;
    const self = `${providerOrigin}${processesPath}/${id}`;
    const document = `${providerOrigin}${documentsPath}/${documentId}`;
    const task = { type: 'UserBrowserTask', id: taskId, url: `${providerOrigin}${reviewPath}?signerProcessId=${id}` };
    const terminalConsent = status !== 'pending' && job.interactionId !== undefined && level !== undefined;
    const documentResult = {
      status, ...(status === 'failed' && { details: { message: 'Unable to sign the document' } }),
    };
    return {
      process_type: signingProcess, id, self,
      ...(terminalConsent && { result: { status } }),
      tasks: { pending: status === 'pending' || terminalConsent ? [task] : [] },
      documents: [{
        id: documentId, url: document,
        ...(terminalConsent && status !== 'canceled' && { result: documentResult }),
        content: `${document}/content`,
      }],
      ...(terminalConsent && { signing_information: {
        labels: level === 'qualified'
          ? ['server', level, 'synthetic:signing-identity', 'synthetic:qscd', 'digitalid']
          : ['server', 'synthetic:signing-identity', level, 'digitalid'],
        sign_identity: { id: identityId, url: `${providerOrigin}${signIdentitiesPath}/${identityId}` },
      } }),
    };
  }

  function reviewDocument(request: Request, url: URL) {
    const correlationId = singleValue(url.searchParams, 'x_correlation_id');
    const job = correlationId === undefined ? undefined : processes.get(correlationId);
    if (!job?.review || !canAccess(job, browserSession(request)) ||
        ['opening', 'account-return'].includes(job.review.stage)) return jsonError(404, 'unknown_document');
    return new Response(job.originalPdf, {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment' },
    });
  }

  // GET or HEAD a signer process's /result.
  function processResult(request: Request, _url: URL, id: string) {
    const unauthorized = bearerFailure(request);
    if (unauthorized) return unauthorized;
    const job = processes.get(id);
    if (!job) return jsonError(410, 'SignerProcessGoneException');
    return job.status === 'pending' ? jsonError(404, pendingResultError) : Response.json({ status: job.status });
  }

  // GET, HEAD, or DELETE a signer process.
  function processResource(request: Request, _url: URL, id: string) {
    const unauthorized = bearerFailure(request);
    if (unauthorized) return unauthorized;
    const job = processes.get(id);
    if (!job) return jsonError(404, 'ProcessNotFoundException');
    if (request.method !== 'DELETE') return Response.json(processMetadata(job));

    documents.set(job.documentId, null);
    if (job.interactionId !== undefined) consents.delete(job.interactionId);
    if (job.viewState !== undefined) qualifiedViews.delete(job.viewState);
    ctx.review.remove(job);
    processes.delete(id);
    return new Response(null, { status: 204 });
  }

  // GET or HEAD a document's metadata or /content.
  function documentRequest(request: Request, _url: URL, id: string, resource?: string) {
    if (resource && resource !== 'content') return jsonError(404, 'NotFoundException');
    const unauthorized = bearerFailure(request);
    if (unauthorized) return unauthorized;
    if (!documents.has(id)) return jsonError(404, 'DocumentNotFoundException');
    const job = documents.get(id);
    if (!resource || request.method === 'HEAD') {
      if (!job) return jsonError(404, 'DocumentNotFoundException');
      if (resource) {
        const filename = job.filename.replace(/[^\x20-\x7E]|["\\;]/g, '_');
        return new Response(null, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename=${filename}` } });
      }
      const self = `${providerOrigin}${documentsPath}/${id}`;
      const signerId = job.documentSignerId;
      const hasCertificate = job.status === 'finished' ||
        (job.status === 'canceled' && job.interactionId !== undefined && job.hasCrossReference);
      return Response.json({ signers: [{
        id: signerId, self: `${self}/${signerId}`, signature_policy_id: job.policy,
        parameters: {
          type: prop(job.parameters, 'type') ?? 'pades-baseline',
          ...(hasCertificate && { certificate: syntheticSigning.certificates[0] }),
          default_digest_algorithm: prop(job.parameters, 'default_digest_algorithm') ?? 'sha256',
          // Object() keeps spread semantics for any JSON value the relying party sent.
          signature_field: { ...Object(prop(job.parameters, 'signature_field')), name: job.field },
        },
      }], id, self });
    }
    let pdf = job?.signedPdf;
    if (job?.status === 'failed' && job.interactionId) pdf = job.originalPdf;
    if (job?.status === 'canceled' && job.interactionId) {
      pdf = job.hasCrossReference
        ? simulatedPdf('canceled', job.id, { signaturePlaceholder: job.field })
        : job.originalPdf;
      if (job.hasCrossReference) validationPdfs.set(pdfKey(pdf), 'canceled');
    }
    return pdf
      ? new Response(pdf, { headers: { 'Content-Type': 'application/pdf' } })
      : new Response('<!doctype html><title>Access denied</title><h1>Access denied</h1>', {
        status: 403, headers: { 'Content-Type': 'text/html' },
      });
  }

  return { signingToken, createProcess, reviewDocument, processResult, processResource, documentRequest };
}
