import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerOrigin as origin } from '../../src/index.js';
import { Buffer } from 'node:buffer';
import {
  signing, signingScope, processType, signaturePolicy, setup, wireShape, assertRequest, assertResponse, signingUpload, uploadForm,
  exchangeAt, type FormPart, type TokenResponse,
} from '../support/contract.js';
import { staging } from '../support/fixtures.js';

// Signing API: client tokens, process upload, and process and document resources.

type TokenFailure = 'missingCredentials' | 'unregisteredClient' | 'missingCredentialsAndType' | 'unsupportedGrant' | 'invalidScope';
type UploadFailure = keyof typeof staging.signingProcess.uploadFailures;

test('signing token failures match the staging OAuth responses', async () => {
  const harness = setup();
  const { request, errors } = staging.signingToken;
  const valid = { grant_type: 'client_credentials', scope: signingScope };
  const basic = 'Basic ' + Buffer.from(`${signing.clientId}:${signing.clientSecret}`).toString('base64');
  const declaredType = { 'Content-Type': request.contentType };
  const authenticated = { ...declaredType, Authorization: basic };

  for (const [name, parameters, headers] of [
    ['missingCredentials', valid, declaredType],
    ['unregisteredClient', valid, { ...declaredType, Authorization: 'Basic ' + Buffer.from('unregistered:unknown').toString('base64') }],
    ['missingCredentialsAndType', valid, {}],
    ['unsupportedGrant', { scope: signingScope }, authenticated],
    ['unsupportedGrant', { ...valid, grant_type: 'password' }, authenticated],
    ['invalidScope', { grant_type: 'client_credentials' }, authenticated],
    ['invalidScope', { ...valid, scope: 'urn:fixture:unknown' }, authenticated],
  ] as [TokenFailure, Record<string, string>, Record<string, string>][]) {
    const expected = errors[name];
    const response = await harness.send(request.path + '?' + new URLSearchParams(parameters), { method: 'POST', headers });
    assert.equal(response.status, expected.status, name);
    for (const [header, value] of Object.entries(errors.headers)) assert.equal(response.headers.get(header), value);
    assert.equal(response.headers.get('www-authenticate'), expected.status === 401 ? errors.clientChallenge : null);
    assert.equal(Date.parse(response.headers.get('expires') ?? ''), harness.now());
    assert.deepEqual(await response.json(), expected.body, name);
  }
});

test('signing tokens accept URL-encoded requests with query parameters taking precedence', async () => {
  const harness = setup();
  const contract = staging.signingToken;
  const grant = { grant_type: 'client_credentials', scope: signingScope };
  const wrongScope = { scope: 'urn:fixture:wrong' };
  const basic = { Authorization: 'Basic ' + Buffer.from(`${signing.clientId}:${signing.clientSecret}`).toString('base64') };
  const posted = { client_id: signing.clientId, client_secret: signing.clientSecret };
  const send = (query: Record<string, string>, body?: Record<string, string>, headers: Record<string, string> = basic) =>
    harness.send(contract.request.path + '?' + new URLSearchParams(query), {
      method: 'POST', headers, ...(body && { body: new URLSearchParams(body) }),
    });

  for (const response of [
    await send(grant),
    await send({}, grant),
    await send({ grant_type: grant.grant_type }, { scope: signingScope }),
    await send(grant, wrongScope),
    await send({}, { ...posted, ...grant }, {}),
  ]) {
    const token = await assertResponse(response, contract);
    assert.equal(token.scope, signingScope);
  }
  const conflict = await send(wrongScope, grant);
  assert.equal(conflict.status, contract.errors.invalidScope.status);
  assert.deepEqual(await conflict.json(), contract.errors.invalidScope.body);
});

test('signing resource errors distinguish unavailable, deleted, and unknown records', async () => {
  const harness = setup();
  const job = await harness.client.startSigning('qualified');
  const contract = staging.signingProcess;
  const errors = contract.resourceErrors;
  const { access_token: token } = await exchangeAt(harness, 0).response.json() as TokenResponse;
  const processPath = `${contract.request.path}/${job.id}`;
  const resultPath = processPath + '/result';
  const get = (url: string | URL) => harness.send(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/pdf' } });
  const cleanup = () => harness.send(processPath, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });

  await assertResponse(await harness.send(resultPath), errors.missingBearer);
  await assertResponse(await harness.send(job.document, { headers: { Authorization: 'Bearer fixture-invalid' } }), errors.rejectedBearer);
  await assertResponse(await harness.send(contract.request.path, { method: 'POST' }), errors.missingBearer);
  const pending = await assertResponse(await get(resultPath), contract.pendingResult);
  assert.equal(pending.error, contract.pendingResult.error);
  async function assertUnavailablePdf() {
    const response = await get(job.document);
    assert.equal(response.status, errors.documentUnavailable.status);
    assert.equal(response.headers.get('content-type'), errors.documentUnavailable.headers['content-type']);
    assert.ok((await response.text()).includes(errors.documentUnavailable.message));
  }
  await assertUnavailablePdf();
  const missingDocument = await assertResponse(await get(new URL('../qa-missing-document/content', job.document)), errors.missingDocument);
  assert.equal(missingDocument.error, errors.missingDocument.error);
  const missingResult = await assertResponse(await get(`${contract.request.path}/qa-missing-process/result`), errors.missingResult);
  assert.equal(missingResult.error, errors.missingResult.error);

  await assertResponse(await cleanup(), contract.cleanup);
  assert.deepEqual(await assertResponse(await get(resultPath), errors.missingResult), missingResult);
  await assertUnavailablePdf();
  const repeated = await assertResponse(await cleanup(), errors.repeatedCleanup);
  assert.equal(repeated.error, errors.repeatedCleanup.error);
  assert.deepEqual(await harness.client.finishSigning(job), { status: 'failed' });

  harness.advance(staging.signingToken.freshLifetimeSeconds * 1000);
  await assertResponse(await get(resultPath), errors.rejectedBearer);
});

for (const level of ['qualified', 'advanced'] as const) {
  test(`the ${level} signing token, multipart request and process links match staging`, async () => {
    const harness = setup();
    const job = await harness.client.startSigning(level);
    const token = exchangeAt(harness, 0);
    const create = exchangeAt(harness, 1);
    const tokenContract = staging.signingToken;
    const processContract = staging.signingProcess;

    const params = assertRequest(token.request, tokenContract.request);
    assert.equal(params.get('grant_type'), 'client_credentials');
    assert.equal(params.get('scope'), signingScope);
    assert.equal(Date.parse(token.response.headers.get('expires') ?? ''), harness.now());
    const credentials = await assertResponse(token.response, tokenContract);
    assert.equal(credentials.expires_in, tokenContract.freshLifetimeSeconds);
    assert.equal(credentials.scope, signingScope);
    assert.equal(credentials.token_type.toLowerCase(), 'bearer');

    assertRequest(create.request, processContract.request);
    assert.equal(create.request.headers.get('authorization'), `Bearer ${credentials.access_token}`);
    assert.match(create.request.headers.get('content-type') ?? '', /^multipart\/form-data;.*boundary=/i);
    const form = await create.request.formData();
    assert.deepEqual([...form.keys()], processContract.request.formFields);
    const document = form.get('document');
    assert.ok(document instanceof File);
    assert.equal(document.type, 'application/pdf');
    assert.match(await document.text(), /^%PDF-/);
    const metadata = JSON.parse(form.get('process') as string);
    assert.deepEqual(wireShape(metadata), processContract.request.metadata);
    assert.deepEqual(metadata.labels, [['digitalid', 'server', level]]);
    assert.equal(metadata.finish_callback_url, signing.finishCallbackUrl);
    assert.equal(metadata.signer.signature_policy_id, signaturePolicy);
    assert.equal(metadata.process_type, processType);

    const location = create.response.headers.get('location');
    const created = await assertResponse(create.response, processContract);
    assert.equal(created.id, job.id);
    assert.equal(created.process_type, processType);
    assert.equal(location, created.self);
    assert.equal(location, `${origin}${processContract.request.path}/${created.id}`);
    assert.equal(created.documents.length, 1);
    assert.equal(created.tasks.pending.length, 1);
    const [uploaded] = created.documents;
    const [approval] = created.tasks.pending;
    const identifierPattern = new RegExp(processContract.identifierPattern);
    assert.match(created.id, identifierPattern);
    assert.match(uploaded.id, identifierPattern);
    assert.equal(uploaded.url, `${origin}/trustedx-resources/esignsp/v2/documents/${uploaded.id}`);
    assert.equal(uploaded.content, uploaded.url + '/content');
    assert.equal(approval.type, 'UserBrowserTask');
    assert.ok(approval.id);
    assert.equal(approval.url, `${origin}/trustedx-resources/esignsp/v2/ui?signerProcessId=${created.id}`);

    const headers = { Authorization: `Bearer ${credentials.access_token}` };
    await assertResponse(await harness.send(created.self + '/result', { headers }), processContract.pendingResult);
    await assertResponse(await harness.send(created.self, { method: 'DELETE', headers }), processContract.cleanup);
  });
}

test('signing metadata links and HEAD responses match staging before and after cleanup', async () => {
  const harness = setup();
  const { send, metadata, document, headers } = await signingUpload(harness);
  const contract = staging.signingProcess;
  const resources = contract.resourceMetadata;
  const field = 'Sign1';
  metadata.signer.parameters = { type: 'pades-baseline', signature_field: { name: field } };
  const createdResponse = await send(uploadForm(['process', JSON.stringify(metadata)], ['document', document]));
  const created = await assertResponse(createdResponse, contract);
  const uploaded = created.documents[0];
  const get = (url: string | URL, method = 'GET') => harness.send(url, { headers, method });
  const json = { status: resources.status, headers: resources.jsonHeaders };

  assert.deepEqual(await assertResponse(await get(created.self), { ...json, body: contract.body }), created);
  await assertResponse(await get(created.self, 'HEAD'), json);
  await assertResponse(await get(created.self + '/result', 'HEAD'), { status: contract.pendingResult.status, headers: resources.jsonHeaders });
  const details = await assertResponse(await get(uploaded.url), { ...json, body: resources.document });
  await assertResponse(await get(uploaded.url, 'HEAD'), json);
  assert.equal(details.id, uploaded.id);
  assert.equal(details.self, uploaded.url);
  assert.equal(details.signers.length, 1);
  const [signer] = details.signers;
  assert.match(signer.id, new RegExp(contract.identifierPattern));
  assert.equal(signer.self, uploaded.url + '/' + signer.id);
  assert.equal(signer.signature_policy_id, signaturePolicy);
  assert.deepEqual(signer.parameters, { ...metadata.signer.parameters, default_digest_algorithm: resources.digestAlgorithm });
  const unavailable = await assertResponse(await get(signer.self), { ...json, status: 404, body: { error: 'string' } });
  assert.equal(unavailable.error, resources.signerLinkError);

  const { status, headers: headHeaders, dispositionPrefix } = resources.contentHead;
  await assertResponse(await get(uploaded.content, 'HEAD'), {
    status, headers: { ...headHeaders, 'content-disposition': dispositionPrefix + document.name },
  });
  assert.equal((await get(uploaded.content)).status, contract.resourceErrors.documentUnavailable.status);
  await assertResponse(await harness.send(created.self), contract.resourceErrors.missingBearer);
  await assertResponse(await harness.send(uploaded.url), contract.resourceErrors.missingBearer);

  await assertResponse(await get(created.self, 'DELETE'), contract.cleanup);
  const missing = { ...json, status: 404, body: { error: 'string' } };
  assert.deepEqual(await assertResponse(await get(created.self), missing), { error: resources.missingProcessError });
  assert.deepEqual(await assertResponse(await get(uploaded.url), missing), { error: contract.resourceErrors.missingDocument.error });
  await assertResponse(await get(uploaded.content, 'HEAD'), { status: 404, headers: resources.jsonHeaders });
  assert.equal((await get(uploaded.content)).status, contract.resourceErrors.documentUnavailable.status);
});

test('single-document upload failures match staging multipart and metadata errors', async () => {
  const harness = setup();
  const { metadata, document, send } = await signingUpload(harness);
  const errors = staging.signingProcess.uploadFailures;
  const process: FormPart = ['process', JSON.stringify(metadata)];
  const file: FormPart = ['document', document];
  const upload = (data: unknown) => uploadForm(['process', JSON.stringify(data)], file);
  const withoutCallback = { ...metadata };
  const withoutSigner = { ...metadata };
  delete withoutCallback.finish_callback_url;
  delete withoutSigner.signer;

  for (const [scenario, body] of [
    ['unsupportedMediaType', 'plain body'],
    ['missingPart', uploadForm()],
    ['expectedProcess', uploadForm(file)],
    ['expectedProcess', uploadForm(file, process)],
    ['missingPart', uploadForm(process)],
    ['expectedDocument', uploadForm(process, ['attachment', document])],
    ['invalidJson', uploadForm(['process', '{ invalid fixture JSON'], file)],
    ['badRequest', upload([])],
    ['badRequest', upload({ ...metadata, process_type: 'urn:fixture:unknown' })],
    ['badRequest', uploadForm(process, ['document', 'plain document field'])],
    ['missingCallback', upload(withoutCallback)],
    ['missingSigner', upload(withoutSigner)],
    ['missingPolicy', upload({ ...metadata, signer: { parameters: metadata.signer.parameters } })],
    ['invalidSigner', upload({ ...metadata, signer: { ...metadata.signer, parameters: { type: 'fixture-unknown' } } })],
  ] as [UploadFailure, string | FormData][]) {
    const expected = errors[scenario];
    const response = await send(body);
    assert.equal(response.status, expected.status, scenario);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('location'), null);
    assert.deepEqual(await response.json(), expected.body, scenario);
  }
});

test('uploads staged inputs before performing the signing operation', async () => {
  const harness = setup();
  const { metadata, document, headers, send } = await signingUpload(harness);
  const process: FormPart = ['process', JSON.stringify(metadata)];
  const file: FormPart = ['document', document];
  const contract = staging.signingProcess;
  const withMetadata = (data: unknown) => uploadForm(['process', JSON.stringify(data)], file);
  const withDocument = (data: string | Blob, type = 'application/pdf') => uploadForm(process, ['document', new File([data], 'fixture.pdf', { type })]);
  const noLabels = { ...metadata };
  delete noLabels.labels;

  for (const form of [
    uploadForm(['process', new File([process[1]], 'process.json', { type: 'application/json' })], file),
    uploadForm(process, file, ['note', 'synthetic trailing data']),
    withMetadata({ ...metadata, signer: { signature_policy_id: signaturePolicy } }),
    withMetadata({ ...metadata, signer: { ...metadata.signer, signature_policy_id: '' } }),
    withMetadata({ ...metadata, signer: { ...metadata.signer, signature_policy_id: 'urn:fixture:unknown-policy' } }),
    withMetadata({ ...metadata, labels: [['digitalid', 'server', 'fixture-unknown']] }),
    withMetadata(noLabels),
    withDocument(document, 'application/octet-stream'),
    withDocument(''),
    withDocument('synthetic non-PDF data'),
  ]) {
    const job = await assertResponse(await send(form), contract);
    const pending = await assertResponse(await harness.send(job.self + '/result', { headers }), contract.pendingResult);
    assert.equal(pending.error, contract.pendingResult.error);
    await assertResponse(await harness.send(job.self, { method: 'DELETE', headers }), contract.cleanup);
  }
});
