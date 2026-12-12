import { authorizationPath, browserAcr, exchangePath, generalProfileScope, logoutPath, profileTypeScope, unifiedIdScope, userInfoPath } from '../protocol/auth.js';
import { pendingResultError, processesPath, signaturePolicy, signingProcess, signingScope, tokenPath, validationPath } from '../protocol/signing.js';
import { actionProfiles, authPolicy, type SoapAction, soapPasswordType, updateSignatureType, xmlnsDss, xmlnsSoap, xmlnsTrustedX, xmlnsWsse } from '../protocol/soap.js';
import { Buffer } from 'node:buffer';
import type { AuthRegistration, FaceRegistration, SigningRegistration, UaePassSimulator } from '../index.js';
import { basicCredentials } from '../shared/http.js';
import { simulatedPdf } from '../shared/pdf.js';
import { escapeXml } from '../shared/soap-xml.js';
import type { Profile, SigningLevel } from '../types.js';

// The playground's backend: the same calls a relying party makes, sent straight to the simulator.

const field = 'Sign1';
const sample = simulatedPdf('sample', 'standalone');

async function expectOk(response: Response): Promise<Response> {
  if (!response.ok) throw new Error('The simulator did not complete the request.');
  return response;
}

export interface PlaygroundClientOptions {
  origin: string;
  auth: AuthRegistration;
  signing: SigningRegistration;
  simulator: Pick<UaePassSimulator, 'handle'>;
}

/** A signing request the relying party started. */
export interface StartedSigning {
  id: string;
  /** The signed document's content URL. */
  document: string;
  /** Where the browser goes to approve. */
  approval: string;
}

export type SigningResult =
  | { status: 'pending' | 'canceled' | 'failed' }
  | { status: 'finished'; pdf: Buffer };

export function createPlaygroundClient({ origin, auth, signing, simulator }: PlaygroundClientOptions) {
  function url(path: string, parameters: Record<string, string> = {}) {
    const target = new URL(path, origin);
    target.search = String(new URLSearchParams(parameters));
    return target;
  }

  const request = (target: string | URL, init?: RequestInit) => simulator.handle(new Request(new URL(target, origin), init));

  async function exchange(code: string, registration: FaceRegistration = auth): Promise<Profile> {
    const tokenUrl = url(exchangePath, {
      grant_type: 'authorization_code', redirect_uri: registration.redirectUri, code,
    });
    const token = await expectOk(await request(tokenUrl, {
      method: 'POST', headers: {
        Authorization: basicCredentials(registration.clientId, registration.clientSecret),
        'Content-Type': 'multipart/form-data; charset=UTF-8',
      },
    }));
    const { access_token: accessToken } = await token.json() as { access_token: string };
    const profile = await expectOk(await request(userInfoPath, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }));
    return await profile.json() as Profile;
  }

  async function signingHeaders() {
    const tokenUrl = url(tokenPath, {
      grant_type: 'client_credentials', scope: signingScope,
    });
    const token = await expectOk(await request(tokenUrl, {
      method: 'POST', headers: {
        Authorization: basicCredentials(signing.clientId, signing.clientSecret), 'Content-Type': 'text/plain',
      },
    }));
    const { access_token: accessToken } = await token.json() as { access_token: string };
    return { Authorization: `Bearer ${accessToken}` };
  }

  async function startSigning(level: SigningLevel): Promise<StartedSigning> {
    const form = new FormData();
    form.set('process', JSON.stringify({
      process_type: signingProcess,
      labels: [['digitalid', 'server', level]],
      finish_callback_url: signing.finishCallbackUrl,
      signer: {
        signature_policy_id: signaturePolicy,
        parameters: {
          type: 'pades-baseline',
          signature_field: {
            name: field,
            location: { page: { number: 'last' }, rectangle: { x: 72, y: 72, width: 320, height: 96 } },
            appearance: { signature_details: { details: [
              { type: 'subject', title: 'Signer Name: ' }, { type: 'date', title: 'Signature Date: ' },
            ] } },
          },
        },
      },
      ui_locales: ['en_US'],
      views: { document_agreement: { skip_server_id: 'false' } },
      timestamp: { provider_id: 'urn:uae:tws:generation:policy:digitalid' },
    }));
    form.set('document', new Blob([sample], { type: 'application/pdf' }), 'simulated-sample.pdf');
    const response = await expectOk(await request(processesPath, {
      method: 'POST', headers: { ...await signingHeaders(), 'Cache-Control': 'no-cache' }, body: form,
    }));
    const { id, documents, tasks } = await response.json() as {
      id: string; documents: [{ content: string }]; tasks: { pending: [{ url: string }] };
    };
    return { id, document: documents[0].content, approval: tasks.pending[0].url };
  }

  async function validate(action: SoapAction, pdf: Buffer): Promise<string> {
    const optionalInput = action === 'Update'
      ? `<dss:ReturnUpdatedSignature Type="${updateSignatureType}"/><css:PdfFieldLabel>${field}</css:PdfFieldLabel>`
      : '<css:ReturnSignerIdentity binary="true"/>';
    const response = await expectOk(await request(validationPath, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: action, TwsAuthN: authPolicy },
      body: `<?xml version="1.0" encoding="UTF-8"?>
      <soap:Envelope xmlns:soap="${xmlnsSoap}" xmlns:dss="${xmlnsDss}" xmlns:css="${xmlnsTrustedX}" xmlns:wsse="${xmlnsWsse}">
        <soap:Header><wsse:Security soap:actor="http://schemas.xmlsoap.org/soap/actor/next" soap:mustUnderstand="1"><wsse:UsernameToken>
          <wsse:Username>${escapeXml(signing.clientId)}</wsse:Username>
          <wsse:Password Type="${soapPasswordType}">${escapeXml(signing.clientSecret)}</wsse:Password>
        </wsse:UsernameToken></wsse:Security></soap:Header>
        <soap:Body><dss:VerifyRequest Profile="${actionProfiles[action]}">
          <dss:OptionalInputs>${optionalInput}</dss:OptionalInputs>
          <dss:InputDocuments><dss:Document><dss:Base64Data MimeType="application/pdf">${pdf.toString('base64')}</dss:Base64Data></dss:Document></dss:InputDocuments>
        </dss:VerifyRequest></soap:Body>
      </soap:Envelope>`,
    }));
    const result = await response.text();
    if (!result.includes(':resultmajor:Success</dss:ResultMajor>')) {
      throw new Error('The simulator could not validate the PDF.');
    }
    return result;
  }

  async function deleteSigning(id: string, headers?: Record<string, string>) {
    await expectOk(await request(`${processesPath}/${id}`, { method: 'DELETE', headers: headers ?? await signingHeaders() }));
  }

  async function finishSigning(job: Pick<StartedSigning, 'id' | 'document'>, idn?: string): Promise<SigningResult> {
    const headers = await signingHeaders();
    const result = await request(`${processesPath}/${job.id}/result`, { headers });
    if (result.status === 404 && (await result.json() as { error?: string }).error === pendingResultError) return { status: 'pending' };
    if (result.status === 410) return { status: 'failed' };

    try {
      const { status } = await (await expectOk(result)).json() as { status: string };
      if (status !== 'finished') return { status: status === 'canceled' ? 'canceled' : 'failed' };

      const document = await expectOk(await request(job.document, { headers }));
      const updated = await validate('Update', Buffer.from(await document.arrayBuffer()));
      const encoded = updated.match(/<dss:Base64Data MimeType="application\/pdf">([A-Za-z0-9+/=]+)<\/dss:Base64Data>/)?.[1];
      if (!encoded) return { status: 'failed' };
      const pdf = Buffer.from(encoded, 'base64');
      const verified = await validate('Verify', pdf);
      const serial = verified.match(/,serialNumber=([0-9]+),C=AE<\/dss:SignerIdentity>/)?.[1];
      if (!serial || !verified.includes(':resultminor:ValidSignature_OnAllDocuments</dss:ResultMinor>') ||
          !verified.includes(`<css:PdfFieldLabel>${field}</css:PdfFieldLabel>`) || serial !== idn?.replaceAll('-', '')) {
        return { status: 'failed' };
      }
      return { status, pdf };
    } finally {
      await deleteSigning(job.id, headers);
    }
  }

  return {
    sample, exchange, startSigning, finishSigning, deleteSigning,
    authorize: (state: string, registration: FaceRegistration = auth, username?: string) => url(authorizationPath, {
      client_id: registration.clientId, redirect_uri: registration.redirectUri, response_type: 'code', state,
      ...(username && { username }),
      scope: username ? generalProfileScope : [generalProfileScope, profileTypeScope, unifiedIdScope].join(' '),
      acr_values: browserAcr, ui_locales: 'en',
    }),
    logout: () => url(logoutPath, { redirect_uri: auth.logoutRedirectUri }),
  };
}
