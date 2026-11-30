import assert from 'node:assert/strict';
import type { Send } from './send.js';

const review = '/trustedx-resources/esignsp/v2/ui';
const flow = '/trustedx-authserver/digitalid-idp/oauth/authz/flow';
const qualifiedForm = 'serverSignatureConsentForm';
export const qualifiedPassword = 'simulator-signing';

export function consentFieldsFromHtml(html: string): Record<string, string> {
  return Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
    .map(([, name, value]) => [name, value]));
}

async function consentFields(send: Send, consent: URL) {
  const response = await send(consent);
  assert.equal(response.status, 200);
  return consentFieldsFromHtml(await response.text());
}

async function followSigningReturn(send: Send, consent: URL, completed: Response, paths: string[]) {
  for (const path of paths) {
    assert.equal(completed.status, 302);
    const next = new URL(completed.headers.get('location')!);
    assert.equal(next.origin, consent.origin);
    assert.equal(next.pathname, path);
    completed = await send(next);
  }
  return completed;
}

export async function postQualifiedDecision(send: Send, consent: URL, decision: 'sign' | 'decline' = 'sign') {
  const fields = await consentFields(send, consent);
  const activate = decision === 'sign'
    ? { [qualifiedForm + '-authorizeButton']: 'Authorize', [qualifiedForm + '-hiddenCurrentPw']: qualifiedPassword }
    : { [qualifiedForm + '-denyButton']: 'Cancel', [qualifiedForm + '-visibleCurrentPw']: '' };
  return send(new URL(consent.pathname, consent), { ...fields, ...activate });
}

export async function submitQualifiedPassword(send: Send, consent: URL, decision: 'sign' | 'decline' = 'sign') {
  const response = await postQualifiedDecision(send, consent, decision);
  return followSigningReturn(send, consent, response, decision === 'sign' ? [flow, review, review] : [review]);
}

// Drive the phone and provider forms for HTTP tests that have no browser running the polling script.
export async function submitAdvancedPhone(send: Send, consent: URL, decision: 'sign' | 'decline' = 'sign') {
  const fields = await consentFields(send, consent);
  const phone = await send(new URL('/_simulator/signing-decision', consent), {
    ...fields, decision, ...(decision === 'sign' && { phone_agreement: 'accepted' }),
  });
  assert.equal(phone.status, 303);
  const waiting = new URL(phone.headers.get('location')!);
  assert.equal(waiting.href, consent.href);
  const completed = await send(new URL(waiting.pathname, waiting), {
    ...fields, 'waitForAuthnForm-pollForAuthn-hidden': '',
  });
  const paths = decision === 'sign'
    ? ['/trustedx-authserver/digitalid-idp/authentication', flow, review, review]
    : [review];
  return followSigningReturn(send, consent, completed, paths);
}
