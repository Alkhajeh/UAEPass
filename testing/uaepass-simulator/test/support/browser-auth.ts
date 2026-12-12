import assert from 'node:assert/strict';
import type { Send } from './send.js';

export interface BrowserWaitingRoutes {
  commonAuth: URL;
  phone: URL;
  context: URL;
  status: URL;
  resumeFields: Record<string, string>;
  cancelFields: Record<string, string>;
}

const commonAuthPath = '/commonauth';
const phonePath = '/_simulator/browser-approval';

export function hiddenInputs(markup: string): Record<string, string> {
  return Object.fromEntries([...markup.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)]
    .map(([, name, value]) => [name, value]));
}

export function browserSignInFields(html: string, persona: string): Record<string, string> {
  const submitValue = html.match(/name="basicPasswordForm-submitButton" value="([^"]+)"/)?.[1];
  assert.ok(submitValue || html.includes('id="basicPasswordForm-submitButton"'));
  return { ...hiddenInputs(html), username: persona, ...(submitValue && { 'basicPasswordForm-submitButton': submitValue }) };
}

export function readBrowserWaiting(html: string, waiting: URL): BrowserWaitingRoutes {
  const form = (id: string) => html.match(new RegExp('<form id="' + id + '"[^>]*>[\\s\\S]*?<\\/form>'))?.[0];
  const resume = form('browser-resume');
  const cancel = form('browser-cancel');
  assert.ok(resume);
  assert.ok(cancel);
  const endpoint = (attribute: string) => {
    const href = resume.match(new RegExp(attribute + '="([^"]+)"'))?.[1];
    assert.ok(href);
    const url = new URL(href.replaceAll('&amp;', '&'), waiting);
    assert.equal(url.origin, waiting.origin);
    url.searchParams.set('_', '1');
    return url;
  };
  return {
    commonAuth: new URL(commonAuthPath, waiting),
    phone: new URL(phonePath, waiting),
    context: endpoint('data-context'),
    status: endpoint('data-status'),
    resumeFields: hiddenInputs(resume),
    cancelFields: hiddenInputs(cancel),
  };
}

export async function submitBrowserDecision(send: Send, routes: BrowserWaitingRoutes, decision: 'approve' | 'decline' | 'cancel') {
  if (decision === 'cancel') return send(routes.commonAuth, routes.cancelFields);

  const connected = await send(routes.context);
  assert.equal(connected.status, 200);
  assert.deepEqual(await connected.json(), { status: 'success' });
  assert.equal((await send(routes.status)).status, 200);
  const phone = await send(routes.phone, { ...routes.resumeFields, decision });
  assert.equal(phone.status, 303);
  assert.equal((await send(routes.status)).status, 200);
  return send(routes.commonAuth, routes.resumeFields);
}
