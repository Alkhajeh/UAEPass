import { randomUUID } from 'node:crypto';
import {
  oauthAuthorizationPath, oauthConsentLifetimeMs, oauthConsentPath, oidcConsentPath, openIdConsentLifetimeMs, providerTenant, sandboxApplication,
} from '../protocol/auth.js';
import { jsonError, sameForm, singleValue } from '../shared/http.js';
import type { AuthContext, BrowserSession } from '../types.js';
import { html, joinHtml, noHtml } from '../ui/html.js';
import { hiddenFields, page } from '../ui/page.js';
import { authorizationFormPost, authorizationRedirect, type GrantRequest } from './outcomes.js';

const generalProfileClaims: readonly (readonly [number, string])[] = [
  [0, 'Mobile'], [1, 'Last Name'], [2, 'UUID'], [4, 'Emirates ID'], [5, 'fullnameEN'], [6, 'fullnameAR'],
  [7, 'firstnameAR'], [8, 'lastnameAR'], [9, 'nationalityEN'], [10, 'Email'], [11, 'nationalityAR'],
  [12, 'First Name'], [13, 'User Type'], [14, 'Gender'],
];
const userClaimsConsent = 'true';
const consentScript = `const form = document.getElementById('consent-form');
form.elements.consent_select_all?.addEventListener('change', () => {
  for (const field of form.querySelectorAll('input[name^="consent_"]:not([name="consent_select_all"])')) {
    field.checked = form.elements.consent_select_all.checked;
  }
});
for (const button of form.querySelectorAll('button[data-decision]')) {
  button.addEventListener('click', () => {
    form.elements.consent.value = button.dataset.decision === 'approve' && form.elements.rememberApproval.checked
      ? 'approveAlways' : button.dataset.decision;
    form.submit();
  });
}`;

export function createAuthorizationConsent(ctx: AuthContext) {
  const { identityOrigin, now, browserSession, finishAuthorization, openIdSessionState, providerErrorPage } = ctx;
  const pending = new Map<string, { session: BrowserSession; expiresAt: number; grant: GrantRequest }>();

  function start(grant: GrantRequest, session: BrowserSession, spQueryParams: string, cookie?: string) {
    const sessionDataKeyConsent = randomUUID();
    const started = now();
    for (const [id, request] of pending) {
      if (request.expiresAt <= started) pending.delete(id);
    }
    const openId = grant.scopes.includes('openid');
    const expiresAt = started + (openId ? openIdConsentLifetimeMs : oauthConsentLifetimeMs);
    pending.set(sessionDataKeyConsent, { session, expiresAt, grant });
    const additionalFields = openId ? {
      requestedClaims: generalProfileClaims.map(([index, label]) => `${index}_${label}`).join(','),
      session_state: openIdSessionState(grant.redirectUri, session),
    } : {};
    return authorizationRedirect(new URL(openId ? oidcConsentPath : oauthConsentPath, identityOrigin), {
      application: sandboxApplication, tenantDomain: providerTenant, scope: '',
      sessionDataKeyConsent, spQueryParams, ...additionalFields,
    }, cookie);
  }

  function pendingConsent(id: string | undefined) {
    if (!id) return undefined;
    const consent = pending.get(id);
    if (!consent) return undefined;
    if (now() >= consent.expiresAt) {
      pending.delete(id);
      return undefined;
    }
    return consent;
  }

  function view(request: Request, url: URL) {
    const id = url.searchParams.get('sessionDataKeyConsent') ?? 'null';
    const consent = pendingConsent(id);
    const grant = consent && browserSession(request)?.id === consent.session.id ? consent.grant : undefined;
    const openId = url.pathname === oidcConsentPath;
    if (grant && grant.scopes.includes('openid') !== openId) return providerErrorPage();
    const appOrigin = grant ? new URL(grant.redirectUri).origin : ctx.appOrigin;
    const requestedClaims = openId ? url.searchParams.get('requestedClaims') : null;
    const claims = [...(requestedClaims ?? '').matchAll(/(?:^|,)(\d+)_([^,]+)/g)];
    const fields = claims.length ? html`
  ${hiddenFields({ user_claims_consent: userClaimsConsent })}
  <label><input type="checkbox" name="consent_select_all">Select all</label>
  ${joinHtml(claims.map(([, index, label]) =>
    html`<label><input type="checkbox" name="consent_${index!}">${label!}</label>`))}` : noHtml;
    const response = page('Share your information', html`
<p>${sandboxApplication} is requesting access to your profile information.</p>
${openId && !claims.length ? html`<form method="post" action="${oauthAuthorizationPath}">
  ${hiddenFields({ sessionDataKeyConsent: id, consent: 'approve' })}
</form>` : noHtml}
<form id="consent-form" method="post" action="${oauthAuthorizationPath}">
  ${fields}
  <label><input type="checkbox" name="rememberApproval">Remember approval</label>
  ${hiddenFields({ sessionDataKeyConsent: id, consent: 'deny' })}
  <button type="button" name="approve" data-decision="approve">Allow</button>
  <button type="button" data-decision="deny">Deny</button>
</form>`, appOrigin, 'login', { language: 'en-US', script: consentScript });
    response.headers.set('Content-Type', 'text/html;charset=UTF-8');
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return response;
  }

  function submit(request: Request, form: URLSearchParams) {
    const id = singleValue(form, 'sessionDataKeyConsent');
    const decision = singleValue(form, 'consent');
    const consent = pendingConsent(id);
    if (!id || !consent) return undefined;
    const { grant, session } = consent;
    const browser = browserSession(request);
    // An open consent page can report denial after sign-out.
    const denyAfterLogout = !browser && session.loggedOut && decision === 'deny';
    if (browser?.id !== session.id && !denyAfterLogout) return undefined;
    if (!form.has('consent')) {
      pending.delete(id);
      const { state } = grant.returnState;
      return authorizationRedirect(new URL(grant.redirectUri), {
        error: 'invalid_request', error_description: 'Empty consent provided', ...(state && { state }),
      });
    }
    if (decision !== 'approve' && decision !== 'approveAlways' && decision !== 'deny') {
      return jsonError(400, 'invalid_request');
    }
    const expected: Record<string, string> = { sessionDataKeyConsent: id, consent: decision };
    if (grant.scopes.includes('openid')) {
      expected.user_claims_consent = userClaimsConsent;
      const availableChoices = ['consent_select_all', ...generalProfileClaims.map(([index]) => 'consent_' + index)];
      for (const name of availableChoices) {
        if (form.has(name)) expected[name] = 'on';
      }
    }
    if (decision === 'approveAlways' || (decision === 'deny' && form.has('rememberApproval'))) {
      expected.rememberApproval = 'on';
    }
    if (!sameForm(form, expected)) return jsonError(400, 'invalid_request');
    pending.delete(id);
    const approving = decision !== 'deny';
    const needsLogin = approving && session.ssoExpiresAt <= now();
    if (approving && !needsLogin) return finishAuthorization(grant, session, request);
    const error = needsLogin
      ? { error: 'login_required', error_description: 'Authentication required' }
      : { error: 'access_denied', error_description: 'access_denied, User denied the consent' };
    const { state } = grant.returnState;
    if (grant.responseMode === 'form_post') {
      return authorizationFormPost(grant.redirectUri, {
        ...error,
        ...(!needsLogin && { session_state: openIdSessionState(grant.redirectUri, session) }),
        ...(state && { state }),
      });
    }
    const fields = { ...error, ...(state && { state }) };
    const callback = new URL(grant.redirectUri);
    if (grant.responseMode === 'fragment' || grant.responseType.includes('token')) {
      callback.hash = new URLSearchParams(fields).toString();
      return authorizationRedirect(callback);
    }
    return authorizationRedirect(callback, fields);
  }

  return { start, view, submit };
}
