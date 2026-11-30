import assert from 'node:assert/strict';
import { test } from 'node:test';
import { soapRequest } from '../support/signing-soap.js';
import { readSoapXml, xmlChild } from '../../src/shared/soap-xml.js';
import { signing, setup, assertStagingSoap } from '../support/contract.js';
import { staging, soapShapes } from '../support/fixtures.js';

// SOAP gateway: methods, faults, and document responses.

type GatewayFault = 'unsupportedAction' | 'unauthenticated' | 'unauthorizedProfile';

/** How the gateway answers one HTTP method. */
interface MethodShape {
  status: number;
  contentType: string | null;
  allow: string | null;
  body?: string;
  title?: string;
  message?: string;
}

interface FailureCase {
  name: string;
  action?: 'Update' | 'Verify';
  /** A gateway fault, or else a document response with this failure result. */
  fault?: GatewayFault;
  failure?: string;
  /** Headers to set, or to remove when null. */
  headers?: Record<string, string | null>;
  edit?: (xml: string) => string;
}

function assertStagingSoapFault(body: string, faultType: GatewayFault) {
  const faults = soapShapes.gatewayFaults;
  const expected = faults[faultType];
  const { soap: namespace } = soapShapes.namespaces;
  const envelope = readSoapXml(body);
  assert.equal(envelope?.namespace, namespace);
  const fault = xmlChild(xmlChild(envelope, namespace, 'Body'), namespace, 'Fault');
  assert.deepEqual(fault?.children.map(({ local }) => local), ['faultcode', 'faultstring', 'faultactor', 'detail']);
  assert.ok(fault);
  const childText = (name: string) => {
    const child = xmlChild(fault, '', name);
    assert.ok(child, name);
    return child.text;
  };
  const [prefix = '', code] = childText('faultcode').split(':');
  assert.equal(fault.namespaces.get(prefix), namespace);
  assert.equal(code, expected.code);
  assert.equal(childText('faultstring'), expected.message);
  assert.equal(childText('faultactor'), faults.actor);
  const detail = xmlChild(xmlChild(fault, '', 'detail'), faults.detailNamespace, 'ErrorMessage');
  const detailChildren = detail?.children.flatMap(child => [child.local, ...child.children.map(({ local }) => local)]);
  assert.deepEqual(detailChildren, expected.detailChildren);
  assert.ok(detail?.text.trim() || detail?.children[0]?.children[0]?.text.trim());
}

test('SOAP methods match the staging HTTP status, headers and body', async () => {
  const harness = setup();
  const path = staging.signingValidation.request.path;
  const httpMethods: Record<string, MethodShape> = soapShapes.httpMethods;
  const variants: { method: string; expected: MethodShape; query?: string; headers?: Record<string, string> }[] = [
    ...Object.entries(httpMethods).map(([method, expected]) => ({ method, expected })),
    { method: 'GET', expected: soapShapes.httpMethods.GET, query: '?wsdl' },
    { method: 'GET', expected: soapShapes.httpMethods.GET, headers: { SOAPAction: 'Verify' } },
    { method: 'HEAD', expected: soapShapes.httpMethods.HEAD, headers: { SOAPAction: 'Update' } },
  ];
  for (const { method, expected, query = '', headers } of variants) {
    const response = await harness.send(path + query, { method, ...(headers && { headers }) });
    assert.equal(response.status, expected.status, method);
    assert.equal(response.headers.get('content-type'), expected.contentType, method);
    assert.equal(response.headers.get('allow'), expected.allow, method);
    for (const name of ['pragma', 'cache-control', 'www-authenticate']) assert.equal(response.headers.get(name), null, method);
    const body = await response.text();
    if (expected.body === 'gatewayFault') assertStagingSoapFault(body, 'unsupportedAction');
    else if (expected.title) {
      assert.ok(body.includes(`<title>${expected.title}</title>`), method);
      if (expected.message) assert.ok(body.includes(expected.message), method);
    } else assert.equal(body, '', method);
  }
});

test('SOAP request failures match the staging gateway faults and document responses', async (t) => {
  const harness = setup();
  const soap = staging.signingValidation;
  const faults = soapShapes.gatewayFaults;
  const omitProfile = (xml: string) => xml.replace(/ Profile="[^"]+"/, '');
  const wrongProfile = (xml: string) => xml.replace(/ Profile="[^"]+"/, ' Profile="urn:synthetic:unsupported"');
  const omitDocument = (xml: string) => xml.replace(/<dss:InputDocuments>[\s\S]*?<\/dss:InputDocuments>/, '');
  const requests: FailureCase[] = [
    { name: 'missing action', fault: 'unsupportedAction', headers: { SOAPAction: null } },
    { name: 'unknown action', fault: 'unsupportedAction', headers: { SOAPAction: 'SyntheticUnknown' } },
    { name: 'missing authentication policy', fault: 'unauthenticated', headers: { TwsAuthN: null } },
    { name: 'unknown authentication policy', fault: 'unauthenticated', headers: { TwsAuthN: 'urn:synthetic:unsupported' } },
    { name: 'missing credentials', fault: 'unauthenticated', edit: (xml: string) => xml.replace(/<soap:Header>[\s\S]*?<\/soap:Header>/, '') },
    { name: 'wrong credentials', fault: 'unauthenticated', edit: (xml: string) => xml.replace(signing.clientSecret, 'synthetic-invalid') },
    { name: 'missing Verify profile', failure: 'missingVerifyProfile', edit: omitProfile },
    { name: 'missing Update profile', action: 'Update', fault: 'unauthorizedProfile', edit: omitProfile },
    { name: 'unknown Verify profile', fault: 'unauthorizedProfile', edit: wrongProfile },
    { name: 'unknown Update profile', action: 'Update', fault: 'unauthorizedProfile', edit: wrongProfile },
    { name: 'missing Verify document', failure: 'missingVerifyDocument', edit: omitDocument },
    { name: 'missing Update document', action: 'Update', failure: 'missingUpdateDocument', edit: omitDocument },
    { name: 'empty Verify document', failure: 'incorrectDocument', edit: (xml: string) => xml.replace(/(<dss:Base64Data[^>]*>)[^<]+/, '$1') },
    { name: 'empty Update document', action: 'Update', failure: 'incorrectDocument', edit: (xml: string) => xml.replace(/(<dss:Base64Data[^>]*>)[^<]+/, '$1') },
    { name: 'generic HTTP content type', failure: 'unsigned', headers: { 'Content-Type': 'text/plain' } },
    { name: 'generic MIME type', failure: 'unsigned', edit: (xml: string) => xml.replace('application/pdf', 'application/octet-stream') },
    { name: 'missing closing envelope with complete SOAP body', failure: 'unsigned', edit: (xml: string) => xml.replace('</soap:Envelope>', '') },
    { name: 'missing signer option with unsigned PDF', failure: 'unsigned', edit: (xml: string) => xml.replace(/<css:ReturnSignerIdentity[^>]*\/>/, '') },
    { name: 'missing field label with unsigned PDF', action: 'Update', failure: 'unsigned', edit: (xml: string) => xml.replace(/<css:PdfFieldLabel>[^<]+<\/css:PdfFieldLabel>/, '') },
    { name: 'missing update option with unsigned PDF', action: 'Update', failure: 'unsigned', edit: (xml: string) => xml.replace(/<dss:ReturnUpdatedSignature[^>]*\/>/, '') },
  ];

  for (const entry of requests) await t.test(entry.name, async () => {
    const action = entry.action ?? 'Verify';
    const request = soapRequest(action, harness.client.sample, signing);
    const headers = new Headers(request.headers);
    for (const [key, value] of Object.entries(entry.headers ?? {})) {
      if (value === null) headers.delete(key);
      else headers.set(key, value);
    }
    const response = await harness.send(soap.request.path, { ...request, headers, body: entry.edit ? entry.edit(request.body) : request.body });
    for (const [key, value] of Object.entries(soap.headers)) assert.equal(response.headers.get(key), value);
    assert.equal(response.headers.get('www-authenticate'), null);
    assert.equal(response.headers.get('cache-control'), null);
    const body = await response.text();
    if (!entry.fault) {
      assert.equal(response.status, soap.status);
      assertStagingSoap(body, action, 'response', entry.failure);
      return;
    }

    assert.equal(response.status, faults.status);
    assertStagingSoapFault(body, entry.fault);
  });
});
