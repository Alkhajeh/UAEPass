import assert from 'node:assert/strict';
import { createUaePassSimulator, providerOrigin as origin, type SimulatorOptions } from '../../src/index.js';
import { createPlaygroundClient } from '../../src/playground/client.js';
import { readSoapXml, type XmlElement, xmlAttribute } from '../../src/shared/soap-xml.js';
import type { SigningLevel } from '../../src/types.js';
import { browserSignInFields, readBrowserWaiting, submitBrowserDecision } from './browser-auth.js';
import {
  entry, item, type RedirectContract, type RequestContract, type ResponseContract, soapShapes, staging,
} from './fixtures.js';

// Shared harness for the contract tests: fixture clients, a fake clock, and wire-shape assertions.

export const appOrigin = 'http://localhost:8789';
export const auth = {
  clientId: 'fixture-auth', clientSecret: 'fixture-auth-secret',
  redirectUri: appOrigin + '/callback', logoutRedirectUri: appOrigin + '/',
};
export const signing = {
  clientId: 'fixture-signing', clientSecret: 'fixture-signing-secret',
  finishCallbackUrl: appOrigin + '/finish',
};
export const signingScope = 'urn:safelayer:eidas:sign:process:document';
export const processType = 'urn:safelayer:eidas:processes:document:sign:esigp';
export const signaturePolicy = 'urn:safelayer:eidas:policies:sign:document:pdf';
export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function assertPassiveRequestCookies(response: Response, expectedContext?: string) {
  const wire = staging.passiveRequestCookie;
  const cookies = response.headers.getSetCookie().filter(cookie => cookie.startsWith(wire.prefix));
  assert.equal(cookies.length, 2);
  const [issued, ...issueAttributes] = cookies[0]!.split('; ');
  const [cleared, ...clearAttributes] = cookies[1]!.split('; ');
  const [name, value] = issued!.split('=');
  assert.ok(name && name.startsWith(wire.prefix));
  const context = name.slice(wire.prefix.length);
  assert.match(context, uuid);
  if (expectedContext !== undefined) assert.equal(context, expectedContext);
  assert.match(value ?? '', uuid);
  assert.equal(cleared, issued);
  assert.deepEqual(issueAttributes, wire.issueAttributes);
  assert.deepEqual(clearAttributes, wire.clearAttributes);
}

export function setup(options: Partial<SimulatorOptions> = {}) {
  let time = Date.UTC(2026, 10, 27, 9);
  const provider = createUaePassSimulator({ auth, signing, origin, now: () => time, ...options });
  const traffic: { request: Request; response: Response }[] = [];
  const simulator = {
    async handle(request: Request) {
      const copy = request.clone();
      const response = await provider.handle(request);
      traffic.push({ request: copy, response: response.clone() });
      return response;
    },
  };
  return {
    client: createPlaygroundClient({ origin, auth, signing, simulator }),
    send: (target: string | URL | Request, init?: RequestInit) => provider.handle(target instanceof Request ? target : new Request(new URL(target, origin), init)),
    traffic, now: () => time, advance: (ms: number) => { time += ms; },
  };
}

export type Harness = ReturnType<typeof setup>;
export type Exchange = Harness['traffic'][number];

/** The recorded request and response at this position in the harness traffic. */
export function exchangeAt(harness: Harness, index: number): Exchange {
  const exchange = harness.traffic[index];
  assert.ok(exchange, `No request was recorded at position ${index}.`);
  return exchange;
}

/** The token endpoint's JSON body. */
export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
}

export function wireShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice(0, 1).map(wireShape);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, wireShape(field)]));
  }
  return value === null ? 'null' : typeof value;
}

export function assertRequest(request: Request, expected: RequestContract) {
  const url = new URL(request.url);
  assert.equal(url.pathname, expected.path);
  assert.equal(request.method, expected.method);
  assert.deepEqual([...url.searchParams.keys()].sort(), expected.queryFields ?? []);
  assert.equal(request.headers.get('authorization')?.split(' ')[0], expected.authorizationScheme);
  if (expected.contentType) assert.equal(request.headers.get('content-type'), expected.contentType);
  if (expected.cacheControl) assert.equal(request.headers.get('cache-control'), expected.cacheControl);
  return url.searchParams;
}

/** Checks the status, headers, and body shape, and returns the parsed JSON body. */
export async function assertResponse(response: Response, expected: ResponseContract): Promise<any> {
  assert.equal(response.status, expected.status);
  for (const [name, value] of Object.entries(expected.headers)) {
    assert.equal(response.headers.get(name), value, name);
  }
  if (expected.body) {
    const data = await response.json();
    assert.deepEqual(wireShape(data), expected.body);
    return data;
  }
  assert.equal(await response.text(), '');
}

export async function openLogin(harness: Harness, authorizeUrl: URL) {
  const contract = staging.browserAuthentication;
  const oauthEntry = redirectTo(await harness.send(authorizeUrl), contract.entry, contract.entry.origin);
  assert.deepEqual(Object.fromEntries(oauthEntry.searchParams), Object.fromEntries(authorizeUrl.searchParams));
  const login = redirectTo(await harness.send(oauthEntry), contract.login, contract.entry.origin);
  const picker = await harness.send(login);
  assert.equal(picker.status, 200);
  assert.equal(picker.headers.get('content-type'), contract.login.contentType);
  assert.equal(picker.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
  assert.match(picker.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  const pageCookie = picker.headers.getSetCookie()[0]?.split(';', 1)[0];
  assert.ok(pageCookie);
  const html = await picker.text();
  const request = login.searchParams.get('sessionDataKey');
  assert.ok(request);
  assert.equal(browserSignInFields(html, 'sop3').sessionDataKey, request);
  const contextLink = html.match(/data-login-context="([^"]+)"/)?.[1];
  assert.ok(contextLink);
  const context = new URL(contextLink.replaceAll('&amp;', '&'), login);
  context.searchParams.set('_', '1');
  const contextRequest = new Request(context);
  assertRequest(contextRequest, contract.entryContext);
  assert.deepEqual([...context.searchParams.keys()], contract.entryContext.queryOrder);
  assert.deepEqual(Object.fromEntries(context.searchParams), {
    application: contract.entryContext.application, authenticators: contract.entryContext.authenticators,
    sessionDataKey: request, tenantDomain: login.searchParams.get('tenantDomain'), _: '1',
  });
  assert.deepEqual(await assertResponse(await harness.send(contextRequest), contract.entryContext), { status: 'success' });
  return { login, request, html, pageCookie };
}

export function redirectTo(response: Response, expected: RedirectContract, expectedOrigin: string): URL {
  assert.equal(response.status, expected.status);
  const location = response.headers.get('location');
  assert.ok(location);
  const url = new URL(location);
  assert.equal(url.origin, expectedOrigin);
  if (expected.path) assert.equal(url.pathname, expected.path);
  if (expected.queryFields) assert.deepEqual([...url.searchParams.keys()].sort(), expected.queryFields);
  return url;
}

export function submitAuthentication(harness: Harness, fields: Record<string, string>) {
  const contract = staging.browserAuthentication;
  return harness.send(new URL(contract.commonAuth.path, contract.entry.origin), {
    method: 'POST', body: new URLSearchParams(fields),
  });
}

export const signingBrowser = (harness: Harness, headers: Record<string, string> = {}) =>
  (url: string | URL, fields?: Record<string, string>) => harness.send(url, fields
  ? { method: 'POST', headers, body: new URLSearchParams(fields) }
  : { headers });

export const authorizationContract = staging.browserAuthentication;
export const authorizationErrors = authorizationContract.authorizationErrors;

export async function assertExpiredAuthorizationResume(harness: Harness, context: string) {
  const { resume, entry } = authorizationContract;
  const wire = staging.identityAuthorizationResumeErrors;
  for (const [method, withClient] of [['GET', false], ['GET', true], ['HEAD', false], ['POST', false]] as const) {
    const url = new URL(resume.path, entry.origin);
    const fields = new URLSearchParams({ sessionDataKey: context, ...(withClient && { client_id: auth.clientId }) });
    if (method !== 'POST') url.search = fields.toString();
    const response = await harness.send(url, { method, ...(method === 'POST' && { body: fields }) });
    const error = redirectTo(response, authorizationErrors.oauthError, entry.origin);
    const expected = withClient ? wire.clientProvided : wire.clientOmitted;
    assert.deepEqual([...error.searchParams.keys()], wire.queryOrder);
    assert.equal(error.searchParams.get('oauthErrorCode'), expected.code);
    assert.equal(error.searchParams.get('oauthErrorMsg'), expected.description);
    assert.match(error.searchParams.get('crId') ?? '', uuid);
    for (const header of ['cache-control', 'content-type', 'pragma', 'vary', 'expires', 'set-cookie']) {
      assert.equal(response.headers.get(header), null, header);
    }
    assert.equal(await response.text(), '');
  }
}

export async function assertProviderAuthorizationError(harness: Harness, url: string | URL) {
  const expected = authorizationErrors.page;
  const response = await harness.send(url);
  assert.equal(response.status, expected.status);
  for (const [name, value] of Object.entries(expected.headers)) assert.equal(response.headers.get(name), value);
  assert.equal(response.headers.get('Location'), null);
  assert.match(response.headers.get('Set-Cookie') ?? '', /^JSESSIONID=[^;]+; Path=\/authenticationendpoint; Secure; HttpOnly$/);
  const html = await response.text();
  assert.ok(html.includes(`<html lang="${expected.language}">`));
  assert.ok(html.includes(`<h1>${expected.heading}</h1>`));
  assert.doesNotMatch(html, /<form\b/);
  return html;
}

export async function authorize(harness: Harness, persona: string, scopes?: string[], remember = false) {
  const contract = staging.browserAuthentication;
  const url = harness.client.authorize('test-state');
  if (scopes) url.searchParams.set('scope', scopes.join(' '));
  assert.equal(url.pathname, '/idshub/authorize');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: auth.clientId, redirect_uri: auth.redirectUri, response_type: 'code', state: 'test-state',
    scope: (scopes ?? item(staging.residentSop3UserInfo.scopeSets, 1)).join(' '),
    acr_values: 'urn:safelayer:tws:policies:authentication:level:low', ui_locales: 'en',
  });

  const { login, request, html } = await openLogin(harness, url);
  const { field, value } = contract.commonAuth.rememberMe;
  const selected = await submitAuthentication(harness, {
    ...browserSignInFields(html, persona), ...(remember && { [field]: value }),
  });
  assert.equal(selected.headers.get('set-cookie'), null);
  assert.equal(selected.headers.get('Cache-Control'), null);
  const waitingFields = [...contract.login.queryFields, ...contract.waiting.additionalQueryFields].sort();
  const waiting = redirectTo(selected, { ...contract.waiting, queryFields: waitingFields }, contract.entry.origin);
  assert.equal(waiting.searchParams.get('sessionDataKey'), request);
  const waitingUi = await harness.send(waiting);
  assert.equal(waitingUi.headers.get('content-type'), contract.waiting.contentType);
  assert.equal(waitingUi.headers.get('Cache-Control'), 'no-store, no-cache, must-revalidate, private');
  const routes = readBrowserWaiting(await waitingUi.text(), waiting);
  let status: any;
  const send = signingBrowser(harness);
  const decision = await submitBrowserDecision(async (target: URL, fields?: Record<string, string>) => {
    const response = await send(target, fields);
    if (target.href === routes.status.href) status = await response.clone().json();
    return response;
  }, routes, 'approve');
  assert.deepEqual({ code: status.code, isConfirmed: status.isConfirmed }, contract.transactionStatus.approved);
  assert.equal(decision.headers.get('Cache-Control'), null);
  assertPassiveRequestCookies(decision, request);
  const commonAuthCookie = decision.headers.getSetCookie().find(cookie => cookie.startsWith('commonAuthId='));
  assert.match(commonAuthCookie ?? '', /^commonAuthId=[^;]+; Path=\/; Secure; HttpOnly; SameSite=None$/);
  const resume = redirectTo(decision, contract.resume, contract.entry.origin);
  assert.equal(resume.searchParams.get('sessionDataKey'), request);
  const approved = await harness.send(resume);
  assert.equal(approved.headers.get('Cache-Control'), null);
  if (scopes?.includes('openid')) {
    assert.ok(approved.headers.getSetCookie().some(cookie => /^opbs=[^;]+; Path=\/; Secure; SameSite=None$/.test(cookie)));
  }
  const callback = redirectTo(approved, scopes?.includes('openid') ? contract.openIdSuccess : contract.success, appOrigin);
  assert.equal(callback.origin + callback.pathname, auth.redirectUri);
  assert.equal(callback.searchParams.get('state'), 'test-state');
  const code = callback.searchParams.get('code');
  assert.ok(code);
  const completed = await assertResponse(await harness.send(routes.status), contract.transactionStatus);
  assert.deepEqual({ code: completed.code, isConfirmed: completed.isConfirmed }, contract.transactionStatus.completed);
  const cookie = approved.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  return { code, cookie, resume, login, waiting, statusUrl: routes.status, contextUrl: routes.context, response: approved };
}

export async function signingUpload(harness: Harness, level: SigningLevel = 'qualified') {
  const start = harness.traffic.length;
  await harness.client.startSigning(level);
  const upload = harness.traffic[start + 1];
  assert.ok(upload);
  const { request } = upload;
  const form = await request.formData();
  const metadata = JSON.parse(form.get('process') as string);
  const headers = new Headers(request.headers);
  headers.delete('content-type');
  return {
    // The playground client always uploads the PDF as a file.
    metadata, document: form.get('document') as File, headers,
    send: (body: NonNullable<RequestInit['body']>) => harness.send(request.url, { method: 'POST', headers, body }),
  };
}

export type FormPart = [name: string, value: string | Blob];

export function uploadForm(...parts: FormPart[]) {
  const form = new FormData();
  for (const [name, body] of parts) form.append(name, body);
  return form;
}

export function assertStagingSoap(
  xml: string, action: 'Update' | 'Verify', direction: 'request' | 'response', failure?: string,
) {
  const shape = readSoapXml(xml);
  assert.ok(shape);
  const namespaces = new Map(Object.entries(soapShapes.namespaces).map(([prefix, uri]) => [uri, prefix]));
  const nameOf = (element: XmlElement) => `${namespaces.get(element.namespace)}:${element.local}`;
  const request = direction === 'request';
  const format = request ? 'dss:VerifyRequest' : 'dss:VerifyResponse';
  const failureShape: { values: Record<string, string>; withoutProfile?: string[] } | undefined =
    failure === undefined ? undefined : entry(soapShapes.failureResults, failure);
  const profile = failureShape?.withoutProfile?.includes(action) ? undefined : soapShapes.profiles[action][direction];
  const children: Record<string, string[]> = request ? {
    ...soapShapes.requestChildren, 'dss:OptionalInputs': soapShapes.optionalInputs[action],
  } : {
    ...soapShapes.responseChildren, 'dss:OptionalOutputs': soapShapes.optionalOutputs[action],
    ...(failureShape && {
      'dss:VerifyResponse': ['dss:Result'],
      'dss:Result': Object.keys(failureShape.values),
    }),
  };
  const resultValues: Record<string, string> = failureShape?.values ?? soapShapes.resultValues;
  function compare(element: XmlElement, parent?: string) {
    const name = nameOf(element);
    assert.deepEqual(element.children.map(nameOf), children[name] ?? [], name);
    const attributes = [...element.attributes.keys()].map(key => {
      const [uri, local] = key.split('\0');
      return uri ? `${namespaces.get(uri)}:${local}` : local;
    }).sort();
    const knownAttributes: Record<string, string[]> = soapShapes.attributes;
    const expectedAttributes = name === format && !profile ? [] : knownAttributes[name] ?? [];
    assert.deepEqual(attributes, [...expectedAttributes].sort(), name);
    const attributeValues: Record<string, Record<string, string>> = soapShapes.attributeValues;
    for (const [key, value] of Object.entries(attributeValues[name] ?? {})) {
      assert.equal(xmlAttribute(element, key), value);
    }
    if (name === format) assert.equal(xmlAttribute(element, 'Profile'), profile);
    const content = element.text.trim();
    assert.equal(Boolean(content), soapShapes.leafText.includes(name), name);
    if (resultValues[name]) assert.equal(content, resultValues[name]);
    if (name === 'css:Identifier') assert.equal(content, entry(soapShapes.policies, parent ?? ''));
    for (const child of element.children) compare(child, name);
  }
  assert.equal(nameOf(shape), 'soap:Envelope');
  compare(shape);
}
