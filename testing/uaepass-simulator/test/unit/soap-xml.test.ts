import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeXml, readSoapXml, xmlAttribute, xmlChild } from '../../src/shared/soap-xml.js';

const soap = 'http://schemas.xmlsoap.org/soap/envelope/';
const dss = 'urn:example:dss';

test('reads elements by namespace, whatever prefix the sender chose', () => {
  for (const [s, d] of [['soap', 'dss'], ['SOAP-ENV', 'x']]) {
    const root = readSoapXml(`<?xml version="1.0"?><!-- note -->
      <${s}:Envelope xmlns:${s}="${soap}" xmlns:${d}="${dss}">
        <${s}:Body><${d}:VerifyRequest Profile="p&amp;1"><${d}:Data>a&lt;b&#65;&#x42;<![CDATA[<raw>]]></${d}:Data></${d}:VerifyRequest></${s}:Body>
      </${s}:Envelope>`);
    assert.ok(root);
    assert.equal(root.namespace, soap);
    assert.equal(root.local, 'Envelope');
    const request = xmlChild(xmlChild(root, soap, 'Body'), dss, 'VerifyRequest');
    assert.equal(xmlAttribute(request, 'Profile'), 'p&1');
    assert.equal(xmlChild(request, dss, 'Data')?.text, 'a<bAB<raw>');
  }
});

test('applies a default namespace to elements but not to unprefixed attributes', () => {
  const root = readSoapXml(`<Envelope xmlns="${soap}" a="1"><Body/></Envelope>`);
  assert.ok(root);
  assert.equal(root.namespace, soap);
  assert.ok(xmlChild(root, soap, 'Body'));
  assert.equal(xmlAttribute(root, 'a'), '1');
});

test('xmlChild returns nothing when the child is missing or repeated', () => {
  const root = readSoapXml(`<e:Envelope xmlns:e="${soap}"><e:Body/><e:Body/></e:Envelope>`);
  assert.equal(xmlChild(root, soap, 'Body'), undefined);
  assert.equal(xmlChild(root, soap, 'Header'), undefined);
  assert.equal(xmlChild(undefined, soap, 'Body'), undefined);
});

test('rejects declarations, unknown entities, and invalid character references', () => {
  for (const source of [
    '<!DOCTYPE e [<!ENTITY x "y">]><e/>',
    '<e>&x;</e>',
    '<e>&amp</e>',
    '<e>&#0;</e>',
    '<e>&#xD800;</e>',
    '<e>&#x110000;</e>',
  ]) assert.equal(readSoapXml(source), undefined, source);
});

test('rejects malformed structure', () => {
  for (const source of [
    '<a:e/>',
    '<e a="1" a="2"/>',
    `<e xmlns:p="${soap}" xmlns:q="${soap}" p:a="1" q:a="2"/>`,
    '<e a=1/>',
    '<e></f>',
    '<e/><f/>',
    'text<e/>',
    '<e><f></e>',
    '<e>',
    '',
  ]) assert.equal(readSoapXml(source), undefined, JSON.stringify(source));
});

test('accepts a missing Envelope end tag only when asked', () => {
  const source = `<s:Envelope xmlns:s="${soap}"><s:Body/>`;
  assert.equal(readSoapXml(source), undefined);
  assert.equal(readSoapXml(source, { allowMissingEnvelopeEnd: true })?.local, 'Envelope');
  assert.equal(readSoapXml('<Other><Body/>', { allowMissingEnvelopeEnd: true }), undefined);
  assert.equal(readSoapXml(`<s:Envelope xmlns:s="${soap}"><s:Body>`, { allowMissingEnvelopeEnd: true }), undefined);
});

test('escapeXml output reads back as the original text', () => {
  const original = `a&b<c>"d'e\rf`;
  assert.equal(escapeXml(original), 'a&amp;b&lt;c&gt;&quot;d&apos;e&#13;f');
  assert.equal(readSoapXml(`<e v="${escapeXml(original)}">${escapeXml(original)}</e>`)?.text, original);
});
