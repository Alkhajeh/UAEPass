import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { test } from 'node:test';
import { providerOrigin as origin } from '../../src/index.js';
import { sessionCookie } from '../../src/protocol/auth.js';
import { acceptSigningReview, loadSigningReview, openSigningReview } from '../support/signing-review.js';
import { consentFieldsFromHtml, postQualifiedDecision, submitAdvancedPhone, submitQualifiedPassword } from '../support/signing-consent.js';
import { Buffer } from 'node:buffer';
import type { SigningLevel } from '../../src/types.js';
import { appOrigin, signing, setup, assertResponse, assertStagingSoap, redirectTo, signingBrowser, authorize, exchangeAt, signingUpload, uploadForm } from '../support/contract.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from '../support/browser-auth.js';
import { soapRequest } from '../support/signing-soap.js';
import type { Send } from '../support/send.js';
import { item, staging } from '../support/fixtures.js';

// Hosted signing review: labels, the document agreement, and the account and consent redirects.

type PdfEdit = (pdf: Buffer) => Buffer;

const damagedPdfs: Record<string, PdfEdit> = {
  'non-PDF bytes': () => Buffer.from('synthetic non-PDF bytes'),
  'a header-only PDF': () => Buffer.from('%PDF-1.4\nsynthetic header-only signing fixture\n'),
  'a PDF without its cross-reference section': (pdf) => pdf.subarray(0, pdf.lastIndexOf('\nxref\n') + 1),
  'a PDF with an out-of-range startxref': (pdf) => Buffer.from(
    pdf.toString('latin1').replace(/startxref\s+\d+/, 'startxref\n999999999'), 'latin1'),
};

function streamCrossReferencePdf(pdf: Buffer): Buffer {
  const offset = pdf.lastIndexOf('\nxref\n') + 1;
  const body = pdf.toString('latin1', 0, offset).replace('%PDF-1.4', '%PDF-1.5');
  const objects = [...body.matchAll(/\n(\d+) 0 obj\b/g)];
  const streamObject = objects.length + 1;
  const size = streamObject + 1;
  const entries = Buffer.alloc(size * 7);
  entries.writeUInt16BE(65535, 5);
  for (const match of objects) {
    const index = Number(match[1]) * 7;
    entries[index] = 1;
    entries.writeUInt32BE(match.index + 1, index + 1);
  }
  entries[streamObject * 7] = 1;
  entries.writeUInt32BE(offset, streamObject * 7 + 1);
  return Buffer.concat([
    Buffer.from(`${body}${streamObject} 0 obj\n<< /Type /XRef /Root 1 0 R /Size ${size} /W [1 4 2] /Length ${entries.length} >>\nstream\n`, 'latin1'),
    entries, Buffer.from(`\nendstream\nendobj\nstartxref\n${offset}\n%%EOF\n`),
  ]);
}

test('an unrecognized signing label fails in review before consent', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const { metadata, document, headers, send } = await signingUpload(harness);
  const contract = staging.signingProcess;
  const process = { ...metadata, labels: [['digitalid', 'server', 'fixture-unknown']] };
  const created = await assertResponse(await send(uploadForm(['process', JSON.stringify(process)], ['document', document])), contract);
  const result = () => harness.send(created.self + '/result', { headers });
  await assertResponse(await result(), contract.pendingResult);

  const browser = signingBrowser(harness, { Cookie: cookie });
  const { url, response } = await loadSigningReview(browser, created.tasks.pending[0].url);
  assert.deepEqual([...url.searchParams.keys()], contract.hostedReview.reviewFields);
  const callback = redirectTo(response, contract.unknownLabelFailure, appOrigin);
  assert.equal(callback.pathname, new URL(signing.finishCallbackUrl).pathname);
  assert.equal(callback.searchParams.get('signer_process_id'), created.id);
  assert.equal(callback.searchParams.get('status'), 'failed');
  assert.deepEqual(await assertResponse(await result(), contract.failedResult), { status: 'failed' });
  await assertResponse(await harness.send(created.self, { method: 'DELETE', headers }), contract.cleanup);
});

for (const [scenario, labels] of [['omitted', undefined], ['empty', []]]) {
  test(`${scenario} signing labels leave the process pending until the identity selection is canceled`, async () => {
    const harness = setup();
    const { cookie } = await authorize(harness, 'sop3');
    const { metadata, document, headers, send } = await signingUpload(harness);
    const contract = staging.signingProcess;
    const uploaded = uploadForm(['process', JSON.stringify({ ...metadata, labels })], ['document', document]);
    const created = await assertResponse(await send(uploaded), contract);
    const result = () => harness.send(created.self + '/result', { headers });
    const browser = signingBrowser(harness, { Cookie: cookie });
    const { url, response } = await loadSigningReview(browser, created.tasks.pending[0].url);
    const review = contract.unlabeledReview;
    assert.equal(response.status, review.status);
    assert.equal(response.headers.get('content-type'), review.contentType);
    const html = await response.text();
    const href = html.match(/<a href="([^"]+)">Cancel<\/a>/)?.[1];
    assert.ok(href);
    assert.match(html, /Select a signing identity/);
    assert.doesNotMatch(html, /<input|<button|Document agreement/);
    await assertResponse(await result(), contract.pendingResult);

    const cancel = new URL(href.replaceAll('&amp;', '&'), url);
    assert.equal(cancel.pathname, url.pathname);
    assert.equal(cancel.searchParams.get('csrf_token'), url.searchParams.get('csrf_token'));
    assert.deepEqual([...cancel.searchParams.keys()].sort(), review.cancel.queryFields);
    assert.equal(cancel.searchParams.get('error'), review.cancel.error);
    assert.match(cancel.searchParams.get('iid') ?? '', new RegExp(review.cancel.interactionIdPattern));
    const unrelated = new URL(cancel);
    unrelated.searchParams.set('iid', 'wrongflow');
    assert.equal((await browser(unrelated)).status, 400);

    const cancelRequest = new Request(cancel, { headers: { Cookie: cookie } });
    assert.equal(cancelRequest.method, review.cancel.method);
    const callback = redirectTo(await harness.send(cancelRequest), review.callback, appOrigin);
    assert.equal(callback.pathname, new URL(signing.finishCallbackUrl).pathname);
    assert.equal(callback.searchParams.get('signer_process_id'), created.id);
    assert.equal(callback.searchParams.get('status'), 'canceled');
    assert.deepEqual(await assertResponse(await result(), contract.finishedResult), { status: 'canceled' });
    await assertResponse(await harness.send(created.self, { method: 'DELETE', headers }), contract.cleanup);
  });
}

type Approve = (send: Send, consent: URL) => Promise<Response>;

test('an abandoned signing gateway does not block a new job in the same browser', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const first = await harness.client.startSigning('qualified');
  const second = await harness.client.startSigning('advanced');
  const browser = signingBrowser(harness, { Cookie: cookie });
  const entry = await browser(new URL(first.approval));
  assert.equal(entry.status, 302);
  const cookieCheck = new URL(entry.headers.get('location')!);
  const abandoned = await browser(cookieCheck);
  assert.equal(abandoned.status, 302);

  const secondLink = new URL(second.approval);
  const blocked = await browser(secondLink);
  assert.equal(blocked.status, 409);
  assert.deepEqual(await blocked.json(), { error: 'signing_in_progress' });
  harness.advance(5 * 60 * 1000);
  await openSigningReview(browser, secondLink);
  assert.equal((await browser(new URL(abandoned.headers.get('location')!))).status, 404);
  await openSigningReview(browser, first.approval);
});

test('canceling at document agreement invalidates the review link', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const job = await harness.client.startSigning('qualified');
  const browser = signingBrowser(harness, { Cookie: cookie });
  const { url } = await openSigningReview(browser, job.approval);

  const canceled = await browser(url, { decision: 'cancel' });
  assert.equal(canceled.status, 302);
  const callback = new URL(canceled.headers.get('location')!);
  assert.equal(callback.searchParams.get('signer_process_id'), job.id);
  assert.equal(callback.searchParams.get('status'), 'canceled');
  assert.equal((await browser(url)).status, 404);
  const agreement = new URL(url);
  agreement.searchParams.set('agree', 'true');
  agreement.searchParams.set('show_signing_details', 'false');
  assert.equal((await browser(agreement)).status, 404);
  assert.deepEqual(await harness.client.finishSigning(job), { status: 'canceled' });
});

test('a finished job can resume its expired browser return from the task link', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const first = await harness.client.startSigning('qualified');
  const second = await harness.client.startSigning('advanced');
  const browser = signingBrowser(harness, { Cookie: cookie });
  const { url } = await openSigningReview(browser, first.approval);
  const contract = staging.signingProcess;
  const consent = redirectTo(await acceptSigningReview(browser, url), contract.qualifiedConsent, origin);
  const approved = await postQualifiedDecision(browser, consent);
  assert.equal(approved.status, 302);
  harness.advance(5 * 60 * 1000);
  await openSigningReview(browser, second.approval);

  let next = await browser(new URL(first.approval));
  for (let remaining = 3; remaining > 0; remaining--) {
    assert.equal(next.status, 302);
    const target = new URL(next.headers.get('location')!);
    assert.equal(target.origin, origin);
    next = await browser(target);
  }
  assert.equal(next.status, 302);
  const callback = new URL(next.headers.get('location')!);
  assert.equal(callback.origin, appOrigin);
  assert.equal(callback.searchParams.get('signer_process_id'), first.id);
  assert.equal(callback.searchParams.get('status'), 'finished');
});

test('a delayed Qualified tab cannot take the callback from a newer job in the same session', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const browser = signingBrowser(harness, { Cookie: cookie });

  async function approveAndPause(approval: string | URL) {
    const { url } = await openSigningReview(browser, approval);
    const consent = redirectTo(await acceptSigningReview(browser, url), staging.signingProcess.qualifiedConsent, origin);
    const approved = await postQualifiedDecision(browser, consent);
    assert.equal(approved.status, 302);
    return new URL(approved.headers.get('location')!);
  }

  async function finishReturn(next: URL, expectedId: string) {
    for (let hop = 0; hop < 3; hop++) {
      assert.equal(next.origin, origin);
      const response = await browser(next);
      assert.equal(response.status, 302);
      next = new URL(response.headers.get('location')!);
    }
    assert.equal(next.origin + next.pathname, signing.finishCallbackUrl);
    assert.equal(next.searchParams.get('signer_process_id'), expectedId);
    assert.equal(next.searchParams.get('status'), 'finished');
  }

  async function assertStopped(link: URL) {
    const response = await browser(link);
    assert.ok(response.status >= 400 && response.status < 500);
    assert.equal(response.headers.get('location'), null);
  }

  const first = await harness.client.startSigning('qualified');
  const olderTab = await approveAndPause(first.approval);
  harness.advance(5 * 60 * 1000);

  const second = await harness.client.startSigning('qualified');
  const newerTab = await approveAndPause(second.approval);
  await assertStopped(olderTab);
  await finishReturn(newerTab, second.id);

  const resumed = await browser(new URL(first.approval));
  assert.equal(resumed.status, 302);
  await assertStopped(newerTab);
  await finishReturn(new URL(resumed.headers.get('location')!), first.id);

  const third = await harness.client.startSigning('qualified');
  const thirdTab = await approveAndPause(third.approval);
  await assertStopped(olderTab);
  await assertStopped(newerTab);
  await finishReturn(thirdTab, third.id);
});

for (const level of ['qualified', 'advanced'] as const) {
  test(`starting ${level} signing in a fresh browser signs in and resumes the original job`, async () => {
    const harness = setup();
    const job = await harness.client.startSigning(level);
    const { access_token: accessToken } = await exchangeAt(harness, 0).response.json() as { access_token: string };
    const signingContract = staging.signingProcess;
    const review = signingContract.hostedReview;
    const wire = signingContract.freshSigningLogin;
    const authWire = staging.browserAuthentication;
    const identityOrigin = authWire.entry.origin;
    const cookies = new Map<string, string>();
    const send = async (url: URL, fields?: Record<string, string>) => {
      const response = await signingBrowser(harness, { Cookie: [...cookies.values()].join('; ') })(url, fields);
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        if (pair) cookies.set(pair.split('=')[0]!, pair);
      }
      return response;
    };
    const signingResult = () => harness.send(`${origin}${signingContract.request.path}/${job.id}/result`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    async function startLogin() {
      const checked = redirectTo(await send(new URL(job.approval)), { status: 302, path: review.ui }, origin);
      assert.equal(checked.searchParams.get('cookieCheck'), 'yes');
      assert.equal(checked.searchParams.get('signerProcessId'), job.id);
      const gateway = redirectTo(await send(checked), { status: 302, path: review.gateway }, origin);
      assert.deepEqual([...gateway.searchParams.keys()].sort(), review.reviewAuthorizationFields);
      const identity = redirectTo(await send(gateway), { status: 302, path: review.identity }, origin);
      assert.equal(identity.search, gateway.search);
      const authentication = redirectTo(await send(identity), { status: 302, path: review.authentication }, origin);
      const opening = await send(authentication);
      assert.equal(opening.status, 200);
      const html = await opening.text();
      const bridge = new URL(wire.bridge, origin);
      assert.ok(html.includes(`action="${bridge.pathname}"`));
      assert.equal((await harness.send(bridge)).status, 404);
      const fields = consentFieldsFromHtml(html);
      assert.deepEqual(Object.keys(fields).sort(), wire.bridgeFields);
      assert.equal(fields.x_correlation_id, job.id);
      const sso = redirectTo(await send(bridge, fields), wire.identityEntry, identityOrigin);
      const login = redirectTo(await send(sso), wire.login, identityOrigin);
      assert.equal(login.searchParams.get('RelayState'), sso.searchParams.get('RelayState'));
      assert.equal(login.searchParams.get('relyingParty'), wire.relyingParty);
      assert.equal(login.searchParams.get('sp'), wire.application);
      const picker = await (await send(login)).text();
      assert.match(picker, /<h1>Login to UAE PASS<\/h1>/);
      const contextLink = picker.match(/data-login-context="([^"]+)"/)?.[1];
      assert.ok(contextLink);
      const context = new URL(contextLink.replaceAll('&amp;', '&'), login);
      context.searchParams.set('_', '1');
      assert.deepEqual([...context.searchParams.keys()], authWire.entryContext.queryOrder);
      assert.equal(context.searchParams.get('application'), wire.application);
      assert.equal(context.searchParams.get('sessionDataKey'), login.searchParams.get('sessionDataKey'));
      assert.deepEqual(await assertResponse(await send(context), authWire.entryContext), { status: 'success' });
      const accountForm = { ...browserSignInFields(picker, 'sop3'), rememberme: '1' };
      assert.deepEqual(Object.keys(accountForm).sort(), wire.accountFormFields);
      const waiting = redirectTo(await send(new URL(authWire.commonAuth.path, login), accountForm),
        authWire.waiting, identityOrigin);
      return readBrowserWaiting(await (await send(waiting)).text(), waiting);
    }

    const cancellation = wire.accountCancellation;
    for (const decision of ['cancel', 'decline'] as const) {
      const waiting = await startLogin();
      await assertResponse(await signingResult(), signingContract.pendingResult);
      const canceled = redirectTo(await submitBrowserDecision(send, waiting, decision), cancellation, identityOrigin);
      assert.equal(canceled.searchParams.get('status'), cancellation.errorStatus);
      assert.equal(canceled.searchParams.get('statusMsg'), cancellation.message);
      assert.equal(canceled.searchParams.get('sp'), wire.application);
      const errorPage = await send(canceled);
      assert.equal(errorPage.status, 200);
      assert.ok((await errorPage.text()).includes(cancellation.message));
      await assertResponse(await signingResult(), signingContract.pendingResult);
    }

    const approval = await startLogin();
    assert.deepEqual(Object.keys(approval.resumeFields).sort(), wire.identityResume.resumeFormFields);
    const resume = redirectTo(await submitBrowserDecision(send, approval, 'approve'), wire.identityResume, identityOrigin);
    const asserted = await send(resume);
    assert.equal(asserted.status, wire.identityResume.responseStatus);
    const assertion = await asserted.text();
    const returned = new URL(wire.samlReplyPath, origin);
    assert.ok(assertion.includes(`action="${returned.href}"`));
    const assertionFields = consentFieldsFromHtml(assertion);
    assert.deepEqual(Object.keys(assertionFields).sort(), wire.samlReplyFields);
    assert.equal((await signingBrowser(harness)(returned, assertionFields)).status, 404);
    const { cookie: unrelatedSession } = await authorize(harness, 'sop3');
    const unrelatedBrowser = new Map(cookies).set(sessionCookie, unrelatedSession);
    const unrelatedReturn = await signingBrowser(harness, { Cookie: [...unrelatedBrowser.values()].join('; ') })(returned, assertionFields);
    assert.equal(unrelatedReturn.status, 400);
    await assertResponse(await signingResult(), signingContract.pendingResult);
    const relay = await send(returned, assertionFields);
    assert.equal(relay.status, 200);
    assert.equal((await send(returned, assertionFields)).status, 404);
    const account = new URL(review.authentication, origin);
    const firstForm = consentFieldsFromHtml(await relay.text());
    assert.deepEqual(Object.keys(firstForm).sort(), review.accountForms[0]);
    const next = await send(account, firstForm);
    assert.equal(next.status, 200);
    const assurance = new URL(wire.assurance.path, origin);
    const assuranceForm = await next.text();
    assert.ok(assuranceForm.includes(`action="${assurance.pathname}"`));
    assert.equal((await send(assurance)).status, 400);
    const assuranceFields = consentFieldsFromHtml(assuranceForm);
    assert.deepEqual(Object.keys(assuranceFields).sort(), wire.assurance.formFields);
    assert.equal(assuranceFields.x_correlation_id, job.id);
    const assuranceReturn = redirectTo(await send(assurance, assuranceFields), wire.assurance, origin);
    const assured = await send(assuranceReturn);
    assert.equal(assured.status, wire.assurance.returnStatus);
    const secondForm = consentFieldsFromHtml(await assured.text());
    assert.deepEqual(Object.keys(secondForm).sort(), review.accountForms[1]);
    const flow = redirectTo(await send(account, secondForm), { status: 302, path: review.flow }, origin);
    const coded = redirectTo(await send(flow), { status: 302, path: review.ui, queryFields: review.authorizationReturnFields }, origin);
    const agreement = redirectTo(await send(coded), { status: 302, path: review.ui, queryFields: review.reviewFields }, origin);
    assert.equal((await harness.send(agreement)).status, 404);
    assert.match(await (await send(agreement)).text(), /Document agreement/);
    await assertResponse(await signingResult(), signingContract.pendingResult);

    const route = level === 'advanced' ? signingContract.advancedConsent : signingContract.qualifiedConsent;
    const consent = redirectTo(await acceptSigningReview(send, agreement), route, origin);
    const approve = level === 'advanced' ? submitAdvancedPhone : submitQualifiedPassword;
    const callback = redirectTo(await approve(send, consent), signingContract.qualifiedCallback, appOrigin);
    assert.equal(callback.searchParams.get('signer_process_id'), job.id);
    assert.equal(callback.searchParams.get('status'), 'finished');
    assert.deepEqual(await assertResponse(await signingResult(), signingContract.finishedResult), { status: 'finished' });
  });
}

for (const level of ['qualified', 'advanced'] as const) {
  test(`${level} terminal signing metadata matches staging after approval, cancellation, and failure`, async () => {
    const harness = setup();
    const { cookie } = await authorize(harness, 'sop3');
    const { metadata, document, headers, send } = await signingUpload(harness, level);
    const signatureField = 'Sign1';
    metadata.signer.parameters = { type: 'pades-baseline', signature_field: { name: signatureField } };
    const browser = signingBrowser(harness, { Cookie: cookie });
    const contract = staging.signingProcess;
    const terminal = contract.terminalMetadata;
    const resources = contract.resourceMetadata;
    const json = { status: resources.status, headers: resources.jsonHeaders };
    const approve = level === 'advanced' ? submitAdvancedPhone : submitQualifiedPassword;
    const consentRoute = level === 'advanced' ? contract.advancedConsent : contract.qualifiedConsent;

    for (const status of ['finished', 'canceled', 'failed'] as const) {
      const input = status === 'failed' ? new File(
        [damagedPdfs['a header-only PDF']!(Buffer.alloc(0))], document.name, { type: document.type },
      ) : document;
      const created = await assertResponse(await send(uploadForm(
        ['process', JSON.stringify(metadata)], ['document', input],
      )), contract);
      const review = await openSigningReview(browser, created.tasks.pending[0].url);
      const consent = redirectTo(await acceptSigningReview(browser, review.url), consentRoute, origin);
      await approve(browser, consent, status === 'canceled' ? 'decline' : 'sign');

      const get = (url: string, method = 'GET') => harness.send(url, { headers, method });
      const entry = created.documents[0];
      const [entryShape] = contract.body.documents;
      assert.ok(entryShape);
      const resultShape = status === 'failed' ? terminal.failedDocumentResult : terminal.processResult;
      const reported = await assertResponse(await get(created.self), { ...json, body: {
        ...contract.body,
        result: terminal.processResult,
        signing_information: terminal.signingInformation,
        documents: [status === 'canceled' ? entryShape : { ...entryShape, result: resultShape }],
      } });
      assert.deepEqual(Object.keys(reported), terminal.processKeys);
      assert.deepEqual(reported.result, { status });
      assert.deepEqual(reported.tasks, created.tasks);
      const [documentEntry] = reported.documents;
      assert.deepEqual(Object.keys(documentEntry), status === 'canceled'
        ? ['id', 'url', 'content'] : ['id', 'url', 'result', 'content']);
      const { result, ...links } = documentEntry;
      assert.deepEqual(links, entry);
      if (status === 'failed') {
        assert.deepEqual(Object.keys(result), ['status', 'details']);
        assert.equal(result.status, status);
        assert.equal(typeof result.details.message, 'string');
      } else if (status === 'finished') {
        assert.deepEqual(result, { status });
      } else {
        assert.equal(result, undefined);
      }
      const { sign_identity: identity, labels } = reported.signing_information;
      assert.match(identity.id, new RegExp(terminal.identityPattern));
      assert.equal(identity.url, origin + terminal.identityPath + identity.id);
      assert.deepEqual(labels.map((label: string, index: number) =>
        terminal.labels[level][index] === null && label.length > 0 ? null : label), terminal.labels[level]);

      const [signerShape] = resources.document.signers;
      assert.ok(signerShape);
      const details = await assertResponse(await get(entry.url), { ...json, body: {
        ...resources.document,
        signers: [{
          ...signerShape,
          parameters: { ...signerShape.parameters, ...(status !== 'failed' && { certificate: 'string' }) },
        }],
      } });
      assert.deepEqual(Object.keys(details), terminal.documentKeys);
      assert.equal(details.id, entry.id);
      assert.equal(details.self, entry.url);
      const [signer] = details.signers;
      assert.deepEqual(Object.keys(signer), terminal.signerKeys);
      assert.equal(signer.parameters.signature_field.name, signatureField);
      if (status !== 'failed') assert.ok(new X509Certificate(Buffer.from(signer.parameters.certificate, 'base64')).subject);

      for (const url of [created.self, created.self + '/result', entry.url]) {
        await assertResponse(await get(url, 'HEAD'), json);
      }
      const head = resources.contentHead;
      await assertResponse(await get(entry.content, 'HEAD'), {
        status: head.status, headers: { ...head.headers, 'content-disposition': head.dispositionPrefix + input.name },
      });
      await assertResponse(await get(created.self, 'DELETE'), contract.cleanup);
    }
  });
}

for (const [level, consentType, approve] of [
  ['qualified', 'qualifiedConsent', submitQualifiedPassword],
  ['advanced', 'advancedConsent', submitAdvancedPhone],
] as [SigningLevel, 'qualifiedConsent' | 'advancedConsent', Approve][]) {
  for (const [scenario, corrupt] of [...Object.entries(damagedPdfs), ['an unknown signature policy', undefined]] as [string, PdfEdit | undefined][]) {
    test(`${level} signing fails after approval for ${scenario}`, async () => {
      const harness = setup();
      const { cookie } = await authorize(harness, 'sop3');
      const { metadata, document, headers, send } = await signingUpload(harness, level);
      const contract = staging.signingProcess;
      const submittedDocument = corrupt
        ? new File([corrupt(Buffer.from(await document.arrayBuffer()))], 'invalid.pdf', { type: 'application/pdf' }) : document;
      const submittedMetadata = corrupt ? metadata
        : { ...metadata, signer: { ...metadata.signer, signature_policy_id: 'urn:fixture:unknown-policy' } };
      const upload = uploadForm(['process', JSON.stringify(submittedMetadata)], ['document', submittedDocument]);
      const job = await assertResponse(await send(upload), contract);
      const result = () => harness.send(job.self + '/result', { headers });
      await assertResponse(await result(), contract.pendingResult);

      const browser = signingBrowser(harness, { Cookie: cookie });
      const hosted = await openSigningReview(browser, job.tasks.pending[0].url);
      const consent = redirectTo(await acceptSigningReview(browser, hosted.url), contract[consentType], origin);
      const callback = redirectTo(await approve(browser, consent), contract.failedCallback, appOrigin);
      assert.equal(callback.pathname, new URL(signing.finishCallbackUrl).pathname);
      assert.equal(callback.searchParams.get('signer_process_id'), job.id);
      assert.equal(callback.searchParams.get('status'), 'failed');
      assert.ok(callback.searchParams.get('csrf_token'));
      assert.deepEqual(await assertResponse(await result(), contract.failedResult), { status: 'failed' });

      const documentUrl = job.documents[0].content;
      const failedDownload = await harness.send(documentUrl, { headers });
      assert.equal(failedDownload.status, contract.failedDocument.status);
      assert.equal(failedDownload.headers.get('content-type'), contract.failedDocument.headers['content-type']);
      const uploadedBytes = Buffer.from(await submittedDocument.arrayBuffer());
      const returnedBytes = Buffer.from(await failedDownload.arrayBuffer());
      assert.equal(returnedBytes.equals(uploadedBytes), contract.failedDocument.matchesUpload);

      const completed = await harness.client.finishSigning({ id: job.id, document: documentUrl });
      assert.deepEqual(completed, { status: 'failed' });
      assert.equal(harness.traffic.some(({ request }) => request.url === documentUrl), false);
      assert.equal(harness.traffic.some(({ request }) => request.headers.has('SOAPAction')), false);
      await assertResponse(await result(), contract.resourceErrors.missingResult);
    });
  }
}

for (const [label, prepare] of [
  ['a PDF without the EOF marker', (pdf) => pdf.subarray(0, pdf.lastIndexOf('%%EOF'))],
  ['a cross-reference stream', streamCrossReferencePdf],
] as [string, PdfEdit][]) {
  test(`Qualified signing accepts ${label} as observed in staging`, async () => {
    const harness = setup();
    const { cookie } = await authorize(harness, 'sop3');
    const { metadata, document, headers, send } = await signingUpload(harness);
    const contract = staging.signingProcess;
    const input = prepare(Buffer.from(await document.arrayBuffer()));
    const upload = uploadForm(['process', JSON.stringify(metadata)], ['document', new File([input], document.name, { type: document.type })]);
    const job = await assertResponse(await send(upload), contract);
    const result = () => harness.send(job.self + '/result', { headers });
    await assertResponse(await result(), contract.pendingResult);
    const browser = signingBrowser(harness, { Cookie: cookie });
    const hosted = await openSigningReview(browser, job.tasks.pending[0].url);
    const consent = redirectTo(await acceptSigningReview(browser, hosted.url), contract.qualifiedConsent, origin);
    const callback = redirectTo(await submitQualifiedPassword(browser, consent), contract.qualifiedCallback, appOrigin);
    assert.equal(callback.searchParams.get('status'), 'finished');
    assert.equal(callback.searchParams.get('signer_process_id'), job.id);
    assert.deepEqual(await assertResponse(await result(), contract.finishedResult), { status: 'finished' });
    const download = await harness.send(job.documents[0].content, { headers });
    assert.equal(download.status, contract.signedDocument.status);
    assert.equal(download.headers.get('content-type'), contract.signedDocument.headers['content-type']);
    const output = Buffer.from(await download.arrayBuffer());
    assert.equal(output.subarray(0, 5).toString(), '%PDF-');
    assert.equal(output.equals(input), false);
    await assertResponse(await harness.send(job.self, { method: 'DELETE', headers }), contract.cleanup);
  });
}

for (const [level, inputKind] of [
  ['qualified', 'valid PDF'], ['advanced', 'valid PDF'], ['advanced', 'non-PDF bytes'],
  ['qualified', 'a header-only PDF'], ['advanced', 'a header-only PDF'], ['qualified', 'a PDF with an out-of-range startxref'],
] as [SigningLevel, string][]) {
  test(`${level} consent cancellation exposes the staging-shaped document for ${inputKind}`, async () => {
    const harness = setup();
    const { cookie } = await authorize(harness, 'sop3');
    const { metadata, document, headers, send } = await signingUpload(harness, level);
    const contract = staging.signingProcess;
    const validPdf = inputKind === 'valid PDF';
    const inputBytes = Buffer.from(await document.arrayBuffer());
    const submitted = validPdf ? document
      : new File([damagedPdfs[inputKind]!(inputBytes)], 'invalid.pdf', { type: 'application/pdf' });
    const upload = uploadForm(['process', JSON.stringify(metadata)], ['document', submitted]);
    const job = await assertResponse(await send(upload), contract);
    const browser = signingBrowser(harness, { Cookie: cookie });
    const hosted = await openSigningReview(browser, job.tasks.pending[0].url);
    const prepared = await acceptSigningReview(browser, hosted.url);
    const consent = redirectTo(prepared, level === 'advanced' ? contract.advancedConsent : contract.qualifiedConsent, origin);
    let canceled;
    if (level === 'qualified') {
      canceled = await submitQualifiedPassword(browser, consent, 'decline');
    } else {
      const fields = consentFieldsFromHtml(await (await browser(consent)).text());
      const post = await browser(new URL(consent.pathname, consent), {
        ...fields, [contract.advancedWaiting.browserCancelButton]: 'Cancel',
      });
      canceled = await browser(redirectTo(post, contract.advancedWaiting.canceledReturn, origin));
    }
    const callback = redirectTo(canceled, contract.qualifiedCallback, appOrigin);
    assert.equal(callback.searchParams.get('status'), 'canceled');
    assert.equal(callback.searchParams.get('signer_process_id'), job.id);

    const documentUrl = job.documents[0].content;
    const response = await harness.send(documentUrl, { headers });
    const expected = contract.canceledDocument;
    assert.equal(response.status, expected.status);
    assert.equal(response.headers.get('content-type'), expected.headers['content-type']);
    const returned = Buffer.from(await response.arrayBuffer());
    const input = Buffer.from(await submitted.arrayBuffer());
    const observed: Record<string, boolean> = { pdfHeader: returned.subarray(0, 5).toString() === '%PDF-', matchesUpload: returned.equals(input) };
    if (validPdf) {
      const pdf = returned.toString('latin1');
      Object.assign(observed, {
        signatureField: /\/FT\s+\/Sig\b/.test(pdf),
        signatureDictionary: /\/Type\s+\/Sig\b/.test(pdf),
        byteRange: /\/ByteRange\s*\[/.test(pdf),
      });
      assert.match(pdf, /\/ByteRange\s*\[0 0 0 0\][\s\S]*\/Contents <00000000>/);
      const soap = staging.signingValidation;
      const verify = await harness.send(soap.request.path, soapRequest('Verify', returned, signing));
      assert.equal(verify.status, soap.status);
      for (const [header, value] of Object.entries(soap.headers)) assert.equal(verify.headers.get(header), value);
      assertStagingSoap(await verify.text(), 'Verify', 'response', 'canceledDocument');
    } else if (inputKind !== 'non-PDF bytes') {
      observed.signatureDictionary = /\/Type\s*\/Sig\b/.test(returned.toString('latin1'));
    }
    const expectedDocument = validPdf ? expected.pdfInput
      : inputKind === 'non-PDF bytes' ? expected.nonPdfInput : expected.damagedPdfInput;
    assert.deepEqual(observed, expectedDocument);

    assert.deepEqual(await harness.client.finishSigning({ id: job.id, document: documentUrl }), { status: 'canceled' });
    assert.equal(harness.traffic.some(({ request }) => request.url === documentUrl || request.headers.has('SOAPAction')), false);
  });
}

test('the hosted agreement serves the original PDF as a staging-style attachment', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const job = await harness.client.startSigning('qualified');
  const headers = { Cookie: cookie };
  const { html } = await openSigningReview(signingBrowser(harness, headers), job.approval);
  const previewLink = html.match(/href="([^"]*\/ui\/documents\/0\?[^"]+)"/)?.[1];
  assert.ok(previewLink);
  const contract = staging.signingProcess.reviewDocument;
  assert.equal(new URL(previewLink, origin).pathname, contract.path);
  const preview = await harness.send(previewLink, { headers });
  assert.equal(preview.status, contract.status);
  assert.equal(preview.headers.get('content-type'), contract.contentType);
  assert.equal(preview.headers.get('content-disposition')?.split(';')[0], contract.disposition);
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), harness.client.sample);
});

for (const level of ['qualified', 'advanced'] as const) {
  test(`Arabic ${level} signing preserves the gateway locale and posts the staging cancellation`, async () => {
    const harness = setup();
    const { cookie } = await authorize(harness, 'sop3');
    const { metadata, document, send } = await signingUpload(harness, level);
    const { arabic, hostedReview, qualifiedApproval, advancedWaiting, qualifiedCallback } = staging.signingProcess;
    const upload = uploadForm(['process', JSON.stringify({ ...metadata, ui_locales: [arabic.processLocale] })], ['document', document]);
    const job = await assertResponse(await send(upload), staging.signingProcess);
    const browser = signingBrowser(harness, { Cookie: cookie });
    const locales: (string | null)[] = [];
    const hostedBrowser: Send = (url, fields) => {
      if ([hostedReview.gateway, hostedReview.identity].includes(url.pathname)) locales.push(url.searchParams.get('ui_locales'));
      return browser(url, fields);
    };
    const hosted = await loadSigningReview(hostedBrowser, job.tasks.pending[0].url);
    const reviewHtml = await hosted.response.text();
    const direction = `<html lang="${arabic.language}" dir="${arabic.contentDirection}">`;
    assert.ok(reviewHtml.includes(direction));
    assert.ok(reviewHtml.includes(`<button id="continueButton">${arabic.continueLabel}</button>`));

    const qualified = level === 'qualified';
    const expectedConsent = qualified ? staging.signingProcess.qualifiedConsent : staging.signingProcess.advancedConsent;
    const consent = redirectTo(await acceptSigningReview(hostedBrowser, hosted.url), expectedConsent, origin);
    assert.deepEqual(locales, Array(4).fill(arabic.gatewayLocale));
    const html = await (await browser(consent)).text();
    assert.ok(html.includes(direction));
    const button = qualified ? 'serverSignatureConsentForm-denyButton' : advancedWaiting.browserCancelButton;
    assert.ok(html.includes(`name="${button}" value="${arabic.cancelValue}"`));
    if (qualified) assert.ok(html.includes(`name="serverSignatureConsentForm-authorizeButton" value="${arabic.qualifiedAuthorizeValue}"`));

    const fields: Record<string, string> = { ...consentFieldsFromHtml(html), [button]: arabic.cancelValue };
    if (qualified) fields['serverSignatureConsentForm-visibleCurrentPw'] = '';
    assert.deepEqual(Object.keys(fields).sort(), qualified ? qualifiedApproval.cancelFormFields : arabic.advancedCancelFields);
    const decision = await browser(new URL(consent.pathname, consent), fields);
    const returnContract = qualified ? qualifiedApproval.canceledReturn : advancedWaiting.canceledReturn;
    const redirected = redirectTo(decision, returnContract, origin);
    assert.equal(redirected.searchParams.get('error'), returnContract.error);
    const callback = redirectTo(await browser(redirected), qualifiedCallback, appOrigin);
    assert.equal(callback.searchParams.get('signer_process_id'), job.id);
    assert.equal(callback.searchParams.get('status'), 'canceled');
    assert.deepEqual(await harness.client.finishSigning({ id: job.id, document: job.documents[0].content }), { status: 'canceled' });
  });
}

test('signing follows the staging account and consent redirects with a correlated review', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const contract = staging.signingProcess.hostedReview;
  const requests: { method: string; path: string; fields: string[]; form: string[]; status: number }[] = [];
  const send: Send = async (url, fields) => {
    assert.equal(url.origin, origin);
    if ([contract.gateway, contract.identity].includes(url.pathname)) {
      const issuingConsent = url.searchParams.has('digests_summary_algorithm');
      assert.equal(url.searchParams.get('ui_locales'), contract.locale);
      assert.equal(url.searchParams.get('response_type'), 'code');
      assert.equal(url.searchParams.get('scope'), issuingConsent ? contract.consentScope : contract.reviewScope);
      if (issuingConsent) {
        assert.equal(url.searchParams.get('digests_summary_algorithm'), contract.digestAlgorithm);
        assert.match(url.searchParams.get('sign_identity_id') ?? '', new RegExp(contract.signIdentityPattern));
      }
    }
    if (url.searchParams.has('cookieCheck')) assert.equal(url.searchParams.get('cookieCheck'), contract.cookieCheck);
    const response = await signingBrowser(harness, { Cookie: cookie })(url, fields);
    requests.push({
      method: fields ? 'POST' : 'GET',
      path: url.pathname,
      fields: [...url.searchParams.keys()].sort(),
      form: Object.keys(fields ?? {}).sort(),
      status: response.status,
    });
    return response;
  };
  const { ui, gateway, identity, authentication, flow } = contract;
  const get = (path: string, fields: string[] = [], status = 302) => ({ method: 'GET', path, fields, form: [], status });
  const post = (form: string[], status: number) => ({ method: 'POST', path: authentication, fields: [], form, status });

  const initial = await harness.client.startSigning('qualified');
  const first = await openSigningReview(send, initial.approval);
  assert.deepEqual(requests.splice(0), [
    get(ui, contract.entryFields),
    get(ui, contract.cookieCheckFields),
    get(gateway, contract.reviewAuthorizationFields),
    get(identity, contract.reviewAuthorizationFields),
    get(authentication, [], 200),
    post(item(contract.accountForms, 0), 200),
    post(item(contract.accountForms, 1), 302),
    get(flow),
    get(ui, contract.authorizationReturnFields),
    get(ui, contract.reviewFields, 200),
  ]);

  const consent = redirectTo(await acceptSigningReview(send, first.url), staging.signingProcess.qualifiedConsent, origin);
  assert.deepEqual(requests.splice(0), [
    get(ui, contract.agreementFields, 200),
    get(ui, contract.readinessFields, 200),
    get(ui, contract.reviewFields),
    get(gateway, contract.consentAuthorizationFields),
    get(identity, contract.consentAuthorizationFields),
    get(flow),
  ]);
  assert.equal((await harness.send(consent)).status, 404);
  const submit = signingBrowser(harness, { Cookie: cookie });
  const denied = staging.signingProcess.qualifiedApproval;
  const canceled = await submitQualifiedPassword(async (uri, fields) => {
    const response = await submit(uri, fields);
    if (fields) {
      assert.equal(uri.search, '');
      assert.deepEqual(Object.keys(fields).sort(), denied.cancelFormFields);
      const returned = redirectTo(response, denied.canceledReturn, origin);
      assert.equal(returned.searchParams.get('error'), denied.canceledReturn.error);
    }
    return response;
  }, consent, 'decline');
  assert.equal(redirectTo(canceled, staging.signingProcess.qualifiedCallback, appOrigin).searchParams.get('status'), 'canceled');

  const repeat = await harness.client.startSigning('advanced');
  const second = await openSigningReview(send, repeat.approval);
  assert.deepEqual(requests.splice(0), [
    get(ui, contract.entryFields),
    get(gateway, contract.reviewAuthorizationFields),
    get(identity, contract.reviewAuthorizationFields),
    get(flow),
    get(ui, contract.authorizationReturnFields),
    get(ui, contract.reviewFields, 200),
  ]);
  redirectTo(await acceptSigningReview(send, second.url), staging.signingProcess.advancedConsent, origin);
  assert.deepEqual(requests, [
    get(ui, contract.agreementFields, 200),
    get(ui, contract.readinessFields, 200),
    get(ui, contract.reviewFields),
    get(gateway, contract.consentAuthorizationFields),
    get(identity, contract.consentAuthorizationFields),
    get(authentication),
  ]);
});
