import type { Buffer } from 'node:buffer';
import { soapShapes as shapes } from './fixtures.js';

const namespaces = Object.entries(shapes.namespaces).map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`).join(' ');

export function soapRequest(
  action: 'Update' | 'Verify', pdf: Buffer, credentials: { clientId: string; clientSecret: string }, signatureField = 'Sign1',
): { method: string; headers: Record<string, string>; body: string } {
  const { clientId, clientSecret } = credentials;
  const inputs = action === 'Verify' ? '<css:ReturnSignerIdentity binary="true"/>'
    : `<dss:ReturnUpdatedSignature Type="${shapes.attributeValues['dss:ReturnUpdatedSignature'].Type}"/><css:PdfFieldLabel>${signatureField}</css:PdfFieldLabel>`;
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8', SOAPAction: action,
      TwsAuthN: 'urn:safelayer:tws:policies:authentication:oauth:clients',
    },
    body: `<soap:Envelope ${namespaces}>
      <soap:Header><wsse:Security soap:actor="http://schemas.xmlsoap.org/soap/actor/next" soap:mustUnderstand="1"><wsse:UsernameToken>
        <wsse:Username>${clientId}</wsse:Username><wsse:Password Type="${shapes.attributeValues['wsse:Password'].Type}">${clientSecret}</wsse:Password>
      </wsse:UsernameToken></wsse:Security></soap:Header>
      <soap:Body><dss:VerifyRequest Profile="${shapes.profiles[action].request}">
        <dss:OptionalInputs>${inputs}</dss:OptionalInputs>
        <dss:InputDocuments><dss:Document><dss:Base64Data MimeType="application/pdf">${pdf.toString('base64')}</dss:Base64Data></dss:Document></dss:InputDocuments>
      </dss:VerifyRequest></soap:Body></soap:Envelope>`,
  };
}
