import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerOrigin as origin } from '../../src/index.js';
import { simulatedPdf } from '../../src/shared/pdf.js';
import { acceptSigningReview, openSigningReview } from '../support/signing-review.js';
import { consentFieldsFromHtml, qualifiedPassword, submitQualifiedPassword } from '../support/signing-consent.js';
import { soapRequest } from '../support/signing-soap.js';
import { Buffer } from 'node:buffer';
import {
  appOrigin, signing, setup, assertRequest, assertResponse, redirectTo, signingBrowser, authorize, assertStagingSoap, exchangeAt,
  type Harness,
} from '../support/contract.js';
import { staging, personas } from '../support/fixtures.js';

// Qualified and Advanced approval through to the signed PDF and its SOAP verification.

test('completed Qualified signing matches the staging callback, PDF, and SOAP structure', async () => {
  const harness = setup();
  const { cookie } = await authorize(harness, 'sop3');
  const job = await harness.client.startSigning('qualified');
  const headers = { Cookie: cookie };
  const send = signingBrowser(harness, headers);
  const { url: review } = await openSigningReview(send, job.approval);
  const next = await acceptSigningReview(send, review);
  const contract = staging.signingProcess;
  const consent = redirectTo(next, contract.qualifiedConsent, origin);
  assert.equal((await harness.send(consent)).status, 404);
  const approvalTrace: { uri: URL; fields: Record<string, string> | undefined; response: Response }[] = [];
  const approved = await submitQualifiedPassword(async (uri, fields) => {
    const response = await send(uri, fields);
    approvalTrace.push({ uri, fields, response });
    return response;
  }, consent);
  const submission = approvalTrace[1];
  assert.ok(submission?.fields);
  assert.equal(submission.uri.search, '');
  assert.deepEqual(Object.keys(submission.fields).sort(), contract.qualifiedApproval.formFields);
  assert.equal(submission.fields['serverSignatureConsentForm-hiddenCurrentPw'], qualifiedPassword);
  for (const [index, expected] of contract.qualifiedApproval.approvalReturns.entries()) {
    redirectTo(approvalTrace[index + 1]!.response, expected, origin);
  }
  const callback = redirectTo(approved, contract.qualifiedCallback, appOrigin);
  assert.equal(callback.origin + callback.pathname, signing.finishCallbackUrl);
  assert.equal(callback.searchParams.get('signer_process_id'), job.id);
  assert.equal(callback.searchParams.get('status'), 'finished');

  harness.traffic.length = 0;
  const finalized = await harness.client.finishSigning(job, personas.sop3.profile.idn);
  assert.ok(finalized.status === 'finished', finalized.status);
  assert.match(finalized.pdf.toString(), /^%PDF-/);
  // Traffic after the reset: token, result, document, Update, Verify, cleanup.
  const result = exchangeAt(harness, 1);
  const document = exchangeAt(harness, 2);
  const update = exchangeAt(harness, 3);
  const verify = exchangeAt(harness, 4);
  const cleanup = exchangeAt(harness, 5);
  assert.deepEqual(await assertResponse(result.response, contract.finishedResult), { status: 'finished' });
  assert.equal(document.response.status, contract.signedDocument.status);
  for (const [header, value] of Object.entries(contract.signedDocument.headers)) {
    assert.equal(document.response.headers.get(header), value);
  }
  const downloadedPdf = Buffer.from(await document.response.arrayBuffer());
  assert.match(downloadedPdf.toString('latin1'), /^%PDF-/);
  const otherField = await harness.send(update.request.url, soapRequest('Update', downloadedPdf, signing, 'SimulatorUnusedField'));
  assert.equal(otherField.status, staging.signingValidation.status);
  const updatedXml = await otherField.text();
  assertStagingSoap(updatedXml, 'Update', 'response');
  assert.match(updatedXml, /<css:PdfFieldLabel>Sign1<\/css:PdfFieldLabel>/);
  const optionalSigner = soapRequest('Verify', downloadedPdf, signing);
  optionalSigner.body = optionalSigner.body.replace('<css:ReturnSignerIdentity binary="true"/>', '');
  const withoutSignerOption = await harness.send(verify.request.url, optionalSigner);
  assert.equal(withoutSignerOption.status, staging.signingValidation.status);
  assertStagingSoap(await withoutSignerOption.text(), 'Verify', 'response');

  const soap = staging.signingValidation;
  const sample = harness.client.sample.toString('latin1');
  const rejectedPdfs: [string, Buffer][] = [
    ['unsigned', harness.client.sample],
    ['unsigned', Buffer.from(sample.replace(/startxref\s+\d+/, 'startxref\n999999999'), 'latin1')],
    ['unsigned', Buffer.from(sample.slice(0, sample.lastIndexOf('startxref')), 'latin1')],
    ['unsigned', Buffer.from(sample.slice(0, sample.lastIndexOf('%%EOF')), 'latin1')],
    ['incorrectDocument', Buffer.from('%PDF-1.4\nSynthetic empty signing fixture\n')],
    ['incorrectDocument', Buffer.from(sample.slice(0, sample.indexOf('\nxref')), 'latin1')],
    ['incorrectDocument', simulatedPdf('canceled', 'fixture', { signaturePlaceholder: 'Sign1' })],
  ];
  assert.deepEqual(soap.actions, ['Update', 'Verify']);
  for (const [exchange, action] of [[update, 'Update'], [verify, 'Verify']] as const) {
    assertRequest(exchange.request, soap.request);
    assert.equal(exchange.request.headers.get('soapaction'), action);
    assert.equal(exchange.response.status, soap.status);
    for (const [header, value] of Object.entries(soap.headers)) {
      assert.equal(exchange.response.headers.get(header), value);
    }
    assertStagingSoap(await exchange.request.clone().text(), action, 'request');
    assertStagingSoap(await exchange.response.text(), action, 'response');
    const requestXml = await exchange.request.clone().text();
    for (const [failure, pdf] of rejectedPdfs) {
      const rejected = await harness.send(exchange.request.url, {
        method: 'POST',
        headers: exchange.request.headers,
        body: requestXml.replace(
          /(<dss:Base64Data MimeType="application\/pdf">)[^<]+(<\/dss:Base64Data>)/,
          '$1' + pdf.toString('base64') + '$2',
        ),
      });
      assert.equal(rejected.status, soap.status);
      for (const [header, value] of Object.entries(soap.headers)) assert.equal(rejected.headers.get(header), value);
      assert.equal(rejected.headers.get('cache-control'), null);
      assert.equal(rejected.headers.get('www-authenticate'), null);
      assertStagingSoap(await rejected.text(), action, 'response', failure);
    }
  }
  let alternatePrefixes = await verify.request.clone().text();
  for (const [original, alternate] of [['soap', 'envelope'], ['dss', 'digitalSig'], ['css', 'provider'], ['wsse', 'security']]) {
    alternatePrefixes = alternatePrefixes
      .replaceAll(`xmlns:${original}=`, `xmlns:${alternate}=`)
      .replaceAll(`<${original}:`, `<${alternate}:`)
      .replaceAll(`</${original}:`, `</${alternate}:`)
      .replaceAll(` ${original}:`, ` ${alternate}:`);
  }
  const withAlternatePrefixes = await harness.send(verify.request.url, {
    method: 'POST', headers: verify.request.headers, body: alternatePrefixes,
  });
  assert.equal(withAlternatePrefixes.status, 200);
  assertStagingSoap(await withAlternatePrefixes.text(), 'Verify', 'response');
  await assertResponse(cleanup.response, contract.cleanup);
});

for (const outcome of ['approve', 'reject-once'] as const) {
  test(`Qualified signing password retry keeps the same process pending (${outcome})`, async () => {
    const harness = setup({ qualifiedApprovalOutcome: outcome });
    const { cookie } = await authorize(harness, 'sop3');
    const job = await harness.client.startSigning('qualified');
    const send = signingBrowser(harness, { Cookie: cookie });
    const { url: review } = await openSigningReview(send, job.approval);
    const contract = staging.signingProcess;
    const consent = redirectTo(await acceptSigningReview(send, review), contract.qualifiedConsent, origin);
    const submit = new URL(consent.pathname, consent);
    const attempt = (html: string, password: string): Record<string, string> => ({
      ...consentFieldsFromHtml(html), 'serverSignatureConsentForm-authorizeButton': 'Authorize',
      'serverSignatureConsentForm-hiddenCurrentPw': password,
    });
    const initial = attempt(await (await send(consent)).text(), outcome === 'reject-once' ? qualifiedPassword : 'incorrect');
    const rejected = await send(submit, initial);
    assert.equal(rejected.status, contract.qualifiedApproval.credentialRejection.status);
    assert.equal(rejected.headers.get('content-type'), contract.qualifiedApproval.credentialRejection.contentType);
    assert.equal(rejected.headers.get('location'), null);
    assert.deepEqual(await harness.client.finishSigning(job, personas.sop3.profile.idn), { status: 'pending' });
    assert.equal(exchangeAt(harness, harness.traffic.length - 1).response.status, contract.qualifiedApproval.credentialRejection.resultStatus);
    assert.equal((await send(submit, initial)).status, 404);

    const retry = await rejected.text();
    assert.match(retry, /The signing password was rejected/);
    assert.match(retry, /type="password"/);
    assert.doesNotMatch(retry, /Signing PIN|Simulated phone/i);
    const updated = attempt(retry, qualifiedPassword);
    assert.deepEqual(Object.keys(updated).sort(), contract.qualifiedApproval.formFields);
    assert.notEqual(updated['javax.faces.ViewState'], initial['javax.faces.ViewState']);
    let response = await send(submit, updated);
    for (const hop of contract.qualifiedApproval.approvalReturns) {
      response = await send(redirectTo(response, hop, origin));
    }
    const callback = redirectTo(response, contract.qualifiedCallback, appOrigin);
    assert.equal(callback.searchParams.get('signer_process_id'), job.id);
    assert.equal(callback.searchParams.get('status'), 'finished');
    assert.equal((await harness.client.finishSigning(job, personas.sop3.profile.idn)).status, 'finished');
  });
}

async function openAdvancedSigning(harness: Harness) {
  const contract = staging.signingProcess;
  const { cookie } = await authorize(harness, 'sop3');
  const job = await harness.client.startSigning('advanced');
  const headers = { Cookie: cookie };
  const send = signingBrowser(harness, headers);
  const { url: review } = await openSigningReview(send, job.approval);
  const next = await acceptSigningReview(send, review);
  const consent = redirectTo(next, contract.advancedConsent, origin);
  const waitingPage = await harness.send(consent, { headers });
  assert.equal(waitingPage.status, contract.advancedWaiting.status);
  const html = await waitingPage.text();
  assert.match(html, /Waiting for approval/);
  assert.match(html, /I agree to sign/);
  assert.doesNotMatch(html, /Signing PIN|Signing password|type="password"/i);
  const fields = consentFieldsFromHtml(html);
  assert.deepEqual(Object.keys(fields).sort(), contract.advancedWaiting.formFields);
  assert.equal(fields.iid, consent.searchParams.get('iid'));
  const browserForm = new URL(consent.pathname, consent);
  const phoneForm = new URL('/_simulator/signing-decision', consent);
  const submit = (url: URL, extra: Record<string, string>) => harness.send(url, {
    method: 'POST', headers, body: new URLSearchParams({ ...fields, ...extra }),
  });
  const poll = contract.advancedWaiting.poll;
  const pollFields = {
    'javax.faces.behavior.event': 'action',
    'javax.faces.partial.ajax': 'true',
    'javax.faces.partial.event': 'click',
    'javax.faces.partial.execute': poll.updateId + ' ' + poll.updateId,
    'javax.faces.partial.render': poll.updateId,
    'javax.faces.source': poll.updateId,
  };
  assert.deepEqual(Object.keys(pollFields).sort(), poll.additionalFormFields);
  return {
    job, consent, submit, phoneForm, browserForm, headers,
    poll: () => submit(browserForm, pollFields),
    resume: () => submit(browserForm, { [poll.updateId]: '' }),
  };
}

test('Advanced signing polls for phone consent and follows the observed successful redirects', async () => {
  const harness = setup();
  const signing = await openAdvancedSigning(harness);
  const contract = staging.signingProcess.advancedWaiting;
  const pending = await signing.poll();
  assert.equal(pending.status, contract.poll.status);
  assert.equal(pending.headers.get('content-type'), contract.poll.contentType);
  const xml = await pending.text();
  assert.ok(xml.includes('<update id="' + contract.poll.updateId + '">'));
  assert.match(xml, /data-ready="false"/);
  assert.equal((await signing.resume()).status, 400);
  assert.equal((await signing.submit(signing.phoneForm, { decision: 'sign' })).status, 400);
  const phone = await signing.submit(signing.phoneForm, { decision: 'sign', phone_agreement: 'accepted' });
  assert.equal(phone.status, 303);
  assert.equal(phone.headers.get('location'), signing.consent.href);
  assert.match(await (await signing.poll()).text(), /data-ready="true"/);

  let response = await signing.resume();
  for (const redirect of contract.approvalReturns) {
    const url = redirectTo(response, redirect, origin);
    response = await harness.send(url, { headers: signing.headers });
  }
  const callback = redirectTo(response, contract.callback, appOrigin);
  assert.equal(callback.searchParams.get('status'), 'finished');
  assert.equal(callback.searchParams.get('signer_process_id'), signing.job.id);
  const result = await harness.client.finishSigning(signing.job, personas.sop3.profile.idn);
  assert.equal(result.status, 'finished');
  assert.match(result.pdf.toString(), /^%PDF-/);
  assert.deepEqual(harness.traffic
    .map(({ request }) => request.headers.get('soapaction')).filter(Boolean), ['Update', 'Verify']);
});

for (const decision of ['browser cancel', 'phone decline', 'phone timeout']) {
  test(`Advanced signing ${decision} returns the staging cancellation and no PDF`, async () => {
    const harness = setup();
    const signing = await openAdvancedSigning(harness);
    const contract = staging.signingProcess.advancedWaiting;
    let response;
    if (decision === 'browser cancel') {
      response = await signing.submit(signing.browserForm, { [contract.browserCancelButton]: 'Cancel' });
    } else {
      if (decision === 'phone timeout') {
        harness.advance(contract.timeoutSeconds * 1_000 - 1);
        assert.match(await (await signing.poll()).text(), /data-ready="false"/);
        harness.advance(1);
        const late = await signing.submit(signing.phoneForm, { decision: 'sign', phone_agreement: 'accepted' });
        assert.equal(late.status, 400);
      } else {
        assert.equal((await signing.submit(signing.phoneForm, { decision: 'decline' })).status, 303);
      }
      assert.match(await (await signing.poll()).text(), /data-ready="true"/);
      response = await signing.resume();
    }
    const review = redirectTo(response, contract.canceledReturn, origin);
    assert.equal(review.searchParams.get('error'), contract.canceledReturn.error);
    const callback = redirectTo(await harness.send(review, { headers: signing.headers }), contract.callback, appOrigin);
    assert.equal(callback.searchParams.get('status'), 'canceled');
    assert.equal(callback.searchParams.get('signer_process_id'), signing.job.id);
    assert.deepEqual(await harness.client.finishSigning(signing.job, personas.sop3.profile.idn), { status: 'canceled' });
    assert.equal(harness.traffic.some(({ request }) => request.headers.has('soapaction')), false);
  });
}
