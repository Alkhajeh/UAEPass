import { randomUUID } from 'node:crypto';
import { personas } from '../personas.js';
import {
  browserAcr, browserTerminalLifetimeMs, codeLifetimeMs, faceDecisionPath, generalProfileScope, mobileOnDevice,
  profileTypeScope, unifiedIdScope,
} from '../protocol/auth.js';
import { mediaType, singleValue } from '../shared/http.js';
import type { AuthContext, CodeGrant } from '../types.js';
import { html } from '../ui/html.js';
import { hiddenFields, page } from '../ui/page.js';
import { simulatedPhone } from '../ui/phone.js';
import { validateAuthorizationRequest } from './authorization-request.js';
import { authorizationRedirect } from './outcomes.js';

const profileScopes = [generalProfileScope, profileTypeScope, unifiedIdScope];

// A face approval is independent of the browser's sign-in session.
export function createFaceVerification({ now, browserWaitSeconds, exchanges }: AuthContext) {
  const pending = new Map<string, { grant: CodeGrant; state: string }>();

  function start(method: string, fields: URLSearchParams, clientId: string, redirectUri: string) {
    const request = validateAuthorizationRequest(method, fields, clientId, redirectUri);
    if (request instanceof Response) return request;
    const { state, responseMode, responseType, requestedScopes: scopes, codeChallenge, prompts } = request;
    const username = singleValue(fields, 'username') ?? '';
    const idn = /^784(?:[0-9]{12}|-[0-9]{4}-[0-9]{7}-[0-9])$/.test(username) ? username.replaceAll('-', '') : '';
    const persona = idn && [...personas.values()].find(candidate => candidate.profile.idn === idn);
    const acr = singleValue(fields, 'acr_values');
    if (!persona || !state?.trim() || responseType !== 'code' || (responseMode && responseMode !== 'query') ||
        (acr !== browserAcr && acr !== mobileOnDevice) || prompts.includes('none') ||
        !scopes.includes(generalProfileScope) || scopes.some(scope => !profileScopes.includes(scope))) {
      return authorizationRedirect(new URL(redirectUri), { error: 'invalid_request', ...(state && { state }) });
    }

    const started = now();
    // Keep the expired callback available to other tabs without extending approval.
    for (const [id, { grant }] of pending) {
      if (started >= grant.expiresAt + browserTerminalLifetimeMs) pending.delete(id);
    }
    const challenge = randomUUID();
    pending.set(challenge, { state, grant: {
      clientId, redirectUri, persona, scopes, codeChallenge, nonce: undefined, acr,
      sessionId: challenge, expiresAt: started + browserWaitSeconds * 1000,
    } });

    const arabic = fields.get('ui_locales') === 'ar';
    const language = arabic ? 'ar' : 'en';
    const title = arabic ? 'التحقق من الوجه' : 'Face verification';
    const name = (arabic ? persona.profile.fullnameAR : persona.profile.fullnameEN) ?? persona.label;
    return page(title, html`<form class="approval-panel" method="post" action="${faceDecisionPath}">
  ${hiddenFields({ challenge })}
  <div class="request-details">
    <h2>${arabic ? 'اختر نتيجة التحقق على الهاتف المحاكى' : 'Choose a result on the simulated phone'}</h2>
    <p>${arabic ? 'هذه محاكاة فقط. لا يتم استخدام الكاميرا أو جمع بيانات الوجه.' : 'This simulation uses no camera and collects no face data.'}</p>
  </div>
  ${simulatedPhone(title, name, 'approve', { face: true, language })}
</form>`, 'approval', { language });
  }

  async function decide(request: Request) {
    if (mediaType(request) !== 'application/x-www-form-urlencoded') return new Response(null, { status: 415 });
    const form = await request.formData();
    const challenge = singleValue(form, 'challenge');
    const decision = singleValue(form, 'decision');
    const entry = challenge && pending.get(challenge);
    if (!challenge || !entry || !decision || !['approve', 'fail', 'cancel'].includes(decision)) {
      return new Response(null, { status: 400 });
    }
    pending.delete(challenge);
    const { grant, state } = entry;
    const time = now();
    if (time >= grant.expiresAt + browserTerminalLifetimeMs) return new Response(null, { status: 400 });
    const callback = new URL(grant.redirectUri);
    if (time >= grant.expiresAt) return authorizationRedirect(callback, { state, error: 'verification_expired' });
    if (decision !== 'approve') {
      return authorizationRedirect(callback, { state, error: decision === 'cancel' ? 'access_denied' : 'verification_failed' });
    }
    const code = randomUUID();
    exchanges.set(code, { ...grant, expiresAt: time + codeLifetimeMs });
    return authorizationRedirect(callback, { state, code });
  }

  return { start, decide };
}
