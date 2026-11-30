import { Buffer } from 'node:buffer';
import { jsonError } from '../shared/http.js';
import type { SignatureEvidence, VerificationOutcome } from '../types.js';
import { hasPdfCrossReference } from '../shared/pdf.js';
import { escapeXml, readSoapXml, xmlAttribute, xmlChild } from '../shared/soap-xml.js';
import {
  actionProfiles, authPolicy, isSoapAction, type SoapAction, resultPrefix, responseProfiles, signerIdentityFormat, updateSignatureType, validationPolicy,
  validSignature, verifyingPolicy, xmlnsDss, xmlnsSoap, xmlnsTrustedX, xmlnsWsse,
} from '../protocol/soap.js';

// POST /trustedx-gw/SoapGateway: Update and Verify for PDFs the simulator signed.

const soapHeaders = { 'Content-Type': 'text/xml;charset=utf-8', Pragma: 'No-cache' };
const missingSignature = 'SignatureObject field does not contain a correct signature to verify';

function result(minor = validSignature) {
  return `<dss:Result><dss:ResultMajor>${resultPrefix}resultmajor:Success</dss:ResultMajor>
    <dss:ResultMinor>${resultPrefix}resultminor:${minor}</dss:ResultMinor></dss:Result>`;
}

const trustInfo = '<css:TrustInfo TrustLabel="Simulated" TrustLevel="trusted"/>';

function timestamps(name: string) {
  return `<css:${name}Values>${result()}<css:${name}Value>${result()}${trustInfo}</css:${name}Value></css:${name}Values>`;
}

function soapResponse(profile: string | undefined, signatureResult: string, outputs = '') {
  return new Response(`<SOAP-ENV:Envelope xmlns:SOAP-ENV="${xmlnsSoap}" xmlns:dss="${xmlnsDss}"${outputs ? ` xmlns:css="${xmlnsTrustedX}"` : ''}>
  <SOAP-ENV:Body><dss:VerifyResponse${profile ? ` Profile="${profile}"` : ''}>${signatureResult}
    ${outputs ? `<dss:OptionalOutputs>${outputs}</dss:OptionalOutputs>` : ''}
  </dss:VerifyResponse></SOAP-ENV:Body>
</SOAP-ENV:Envelope>`, { headers: soapHeaders });
}

function soapFault(code: 'Server' | 'Client', message: string, headers: Record<string, string> = soapHeaders) {
  const detail = code === 'Server'
    ? '<InternalGatewayException><Description>Unsupported SOAP action</Description></InternalGatewayException>'
    : message;
  const body = `<SOAP-ENV:Envelope xmlns:SOAP-ENV="${xmlnsSoap}" xmlns:sfx="http://www.safelayer.com">
  <SOAP-ENV:Body><SOAP-ENV:Fault>
    <faultcode>SOAP-ENV:${code}</faultcode><faultstring>${message}</faultstring>
    <faultactor>urn:safelayer:tws:services:gw:2.1</faultactor><detail><sfx:ErrorMessage>${detail}</sfx:ErrorMessage></detail>
  </SOAP-ENV:Fault></SOAP-ENV:Body>
</SOAP-ENV:Envelope>`;
  return new Response(Buffer.from(body), { status: 500, headers });
}

function methodResponse(method: string) {
  if (method === 'OPTIONS') return new Response(null, { headers: { Allow: 'GET, HEAD, POST, OPTIONS' } });
  if (method === 'GET' || method === 'HEAD') return soapFault('Server', 'TrustedX Gateway Internal Error', {});
  const disallowed = method === 'PUT' || method === 'DELETE';
  const status = disallowed ? 405 : 501;
  const title = `HTTP Status ${status} – ${disallowed ? 'Method Not Allowed' : 'Not Implemented'}`;
  const message = disallowed ? `<p>HTTP method ${method} is not supported by this URL</p>` : '';
  return new Response(`<!doctype html><html lang="en"><head><title>${title}</title></head><body><h1>${title}</h1>${message}</body></html>`,
    { status, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
}

interface Rejection {
  major?: string;
  minor?: string;
  message?: string;
}

function rejectedRequest(
  profile: string | undefined,
  { major = 'RequesterError', minor = `${resultPrefix}resultminor:NotSupported`, message }: Rejection = {},
) {
  return soapResponse(profile, `<dss:Result>
    <dss:ResultMajor>${resultPrefix}resultmajor:${major}</dss:ResultMajor>
    <dss:ResultMinor>${minor}</dss:ResultMinor>
    ${message ? `<dss:ResultMessage>${message}</dss:ResultMessage>` : ''}
  </dss:Result>`);
}

function signatureResponse(action: SoapAction, job: SignatureEvidence, serial: string, minor = validSignature) {
  const update = action === 'Update';
  const signer = escapeXml(`CN=Simulated ${job.signerLabel},serialNumber=${serial},C=AE`);
  const document = update ? `<dss:DocumentWithSignature><dss:XMLData>
    <dss:Base64Data MimeType="application/pdf">${job.finalizedPdf.toString('base64')}</dss:Base64Data>
  </dss:XMLData></dss:DocumentWithSignature>` : '';
  const outputs = `<dss:SigningTime ThirdPartyTimestamp="true">${job.signedAt}</dss:SigningTime>
    <dss:SignerIdentity Format="${signerIdentityFormat}">${signer}</dss:SignerIdentity>
    ${trustInfo}
    ${update ? '' : timestamps('ArchiveTimeStamp')}
    ${timestamps('TimeStamp')}
    <css:TrustInfoSummary TrustLevel="trusted"/>
    <css:VerifyingPolicy><css:Identifier Qualifier="URI">${verifyingPolicy}</css:Identifier></css:VerifyingPolicy>
    <css:ValidationPolicy><css:Identifier Qualifier="URI">${validationPolicy}</css:Identifier></css:ValidationPolicy>
    <css:PdfFieldLabel>${escapeXml(job.field)}</css:PdfFieldLabel>${document}
    <css:NumberPdfSignatures>1</css:NumberPdfSignatures>`;
  return soapResponse(responseProfiles[action], result(minor), outputs);
}

function rejectedPdfResponse(action: SoapAction, pdf: Buffer) {
  const source = pdf.toString('latin1');
  // SOAP can recover a plain cross-reference table even when the startxref pointer is missing or wrong.
  const readable = source.startsWith('%PDF-') && (hasPdfCrossReference(pdf) || /^xref[\t\r\n ]/m.test(source));
  const emptySignature = /\/ByteRange\s*\[\s*0\s+0\s+0\s+0\s*\]/.test(source);
  if (!readable || emptySignature) {
    return rejectedRequest(action === 'Update' ? responseProfiles.Update : undefined, { message: 'Incorrect PDF document' });
  }
  return rejectedRequest(responseProfiles[action], {
    minor: 'urn:safelayer:dss:1.0:resultminor:IncorrectFormatInData', message: missingSignature,
  });
}

export interface ValidationOptions {
  clientId: string;
  clientSecret: string;
  verificationOutcome: VerificationOutcome;
  lookupPdf: (pdf: Buffer) => SignatureEvidence | 'canceled' | undefined;
}

export async function validatePdf(
  request: Request, { clientId, clientSecret, verificationOutcome, lookupPdf }: ValidationOptions,
): Promise<Response> {
  if (request.method !== 'POST') return methodResponse(request.method);
  const action = request.headers.get('SOAPAction');
  if (action === null || !isSoapAction(action)) return soapFault('Server', 'TrustedX Gateway Internal Error');
  if (request.headers.get('TwsAuthN') !== authPolicy) return soapFault('Client', 'Message not authenticated');

  // The staging gateway accepts an otherwise complete SOAP message without the final Envelope end tag.
  const envelope = readSoapXml(await request.text(), { allowMissingEnvelopeEnd: true });
  if (envelope?.namespace !== xmlnsSoap || envelope.local !== 'Envelope') return jsonError(400, 'invalid_request');
  const header = xmlChild(envelope, xmlnsSoap, 'Header');
  const security = xmlChild(header, xmlnsWsse, 'Security');
  const credential = xmlChild(security, xmlnsWsse, 'UsernameToken');
  if (xmlChild(credential, xmlnsWsse, 'Username')?.text !== clientId ||
      xmlChild(credential, xmlnsWsse, 'Password')?.text !== clientSecret) {
    return soapFault('Client', 'Message not authenticated');
  }

  const body = xmlChild(envelope, xmlnsSoap, 'Body');
  const operation = xmlChild(body, xmlnsDss, 'VerifyRequest');
  const profile = xmlAttribute(operation, 'Profile');
  if (operation && profile === undefined && action === 'Verify') return rejectedRequest(undefined, { major: 'ResponderError' });
  if (profile !== actionProfiles[action]) return soapFault('Client', 'Authorization error');
  const inputs = xmlChild(operation, xmlnsDss, 'OptionalInputs');
  const docs = xmlChild(operation, xmlnsDss, 'InputDocuments');
  const document = xmlChild(docs, xmlnsDss, 'Document');
  const data = xmlChild(document, xmlnsDss, 'Base64Data');
  if (!data) {
    return action === 'Update' ? rejectedRequest(responseProfiles.Update, { message: missingSignature })
      : rejectedRequest(undefined, { message: 'No input document specified' });
  }
  const encoded = data.text.replace(/\s+/g, '');
  const pdf = Buffer.from(encoded, 'base64');
  if (pdf.toString('base64') !== encoded) return jsonError(400, 'invalid_request');
  const job = lookupPdf(pdf);
  if (job === 'canceled') {
    return action === 'Verify' ? rejectedRequest(undefined, { major: 'ResponderError' }) : rejectedPdfResponse(action, pdf);
  }
  if (!job) return rejectedPdfResponse(action, pdf);
  const field = xmlChild(inputs, xmlnsTrustedX, 'PdfFieldLabel')?.text;
  const signerOption = xmlChild(inputs, xmlnsTrustedX, 'ReturnSignerIdentity');
  const validInputs = action === 'Update'
    ? Boolean(field) && xmlAttribute(xmlChild(inputs, xmlnsDss, 'ReturnUpdatedSignature'), 'Type') === updateSignatureType
    : !signerOption || xmlAttribute(signerOption, 'binary') === 'true';
  if (!validInputs || xmlAttribute(data, 'MimeType') !== 'application/pdf') return jsonError(400, 'invalid_request');

  const serial = job.signerIdn.replaceAll('-', '');
  if (action === 'Update') {
    if (!pdf.equals(job.signedPdf)) return jsonError(400, 'invalid_request');
    return signatureResponse(action, job, serial);
  }

  const minor = verificationOutcome === 'invalid' ? 'InvalidSignature' : validSignature;
  const verifiedSerial = verificationOutcome === 'wrong-signer' ? '784000000000999' : serial;
  return signatureResponse(action, job, verifiedSerial, minor);
}
