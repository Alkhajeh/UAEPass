import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  browserConfirmation, codeLifetimeMs, deniedDeviceAuthorizationPath, mobileOnDevice, oauthAuthorizationPath, prefillIdCookie, providerTenant,
  retryPath, signingLoginCancelMessage, signingLoginCancelStatus, signingLoginErrorPath, stagingMapKeys, unauthorizedGrantDescription,
  type AuthorizationResponseType, type FinalBrowserConfirmation,
} from '../protocol/auth.js';
import { cookieValue } from '../shared/http.js';
import type { AuthConfig, AuthState, Authorization, BrowserSession, CodeGrant } from '../types.js';
import { html, noHtml, type SafeHtml } from '../ui/html.js';
import { hiddenFields, page } from '../ui/page.js';
import type { createOpenId } from './openid.js';
import { issueAccessToken } from './token.js';

// The ways an authorization request ends: a code, a cancellation, a retry page, or a provider error.
export type GrantRequest = Pick<CodeGrant, 'redirectUri' | 'scopes' | 'nonce' | 'codeChallenge' | 'acr' | 'invalidClaims'> & {
  includeAuthTime?: boolean;
  returnState: Authorization['returnState'];
  responseMode: string | undefined;
  responseType: AuthorizationResponseType;
};

export function authorizationRedirect(target: URL, fields: Record<string, string> = {}, cookie?: string, status = 302) {
  const query = new URLSearchParams(fields).toString();
  // Staging appends response fields even when the registered query already uses their names.
  if (query) target.search += (target.search ? '&' : '') + query;
  return new Response(null, { status, headers: { Location: target.href, ...(cookie && { 'Set-Cookie': cookie }) } });
}

export function authorizationFragment(redirectUri: string, fields: Record<string, string>, cookie?: string) {
  const callback = new URL(redirectUri);
  callback.hash = new URLSearchParams(fields).toString();
  return authorizationRedirect(callback, {}, cookie);
}

export function identitySessionCookie(path: string, id = randomUUID()) {
  return `JSESSIONID=${id}; Path=${path}; Secure; HttpOnly`;
}

function commonAuthSessionCookie() {
  return `commonAuthId=${randomUUID()}; Path=/; Secure; HttpOnly; SameSite=None`;
}

export function postAuthenticationCookies(sessionDataKey: string = randomUUID()) {
  const cookie = `pastr-${sessionDataKey}=${randomUUID()}`;
  const attributes = 'Path=/; Secure; HttpOnly; SameSite=Strict';
  return [`${cookie}; ${attributes}`, `${cookie}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; ${attributes}`];
}

export function redirectApprovedAuthorization(
  identityOrigin: string, sessionDataKey: string, prefillCookie?: string, resumePath = oauthAuthorizationPath,
) {
  const response = authorizationRedirect(new URL(resumePath, identityOrigin), { sessionDataKey }, prefillCookie);
  for (const cookie of postAuthenticationCookies(sessionDataKey)) response.headers.append('Set-Cookie', cookie);
  response.headers.append('Set-Cookie', commonAuthSessionCookie());
  return response;
}

export const expiredPrefillCookie = `${prefillIdCookie}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Secure; SameSite=Strict`;

export function authorizationFormPost(redirectUri: string, fields: Record<string, string>, cookie?: string) {
  const formFields = Object.fromEntries(Object.entries(fields).filter(([key, value]) => key !== 'state' || value !== ''));
  const form = html`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign-in response</title></head><body>
<form id="authorization-response" method="post" action="${redirectUri}">
${hiddenFields(formFields)}
<noscript><button type="submit">Continue</button></noscript>
</form><script>document.getElementById('authorization-response').submit();</script></body></html>`;
  return new Response(form.toString(), { headers: {
    'Content-Type': 'text/html', Vary: 'accept-encoding', ...(cookie && { 'Set-Cookie': cookie }),
  } });
}

export function waitingContextError() {
  return new Response(
    '<!doctype html><html lang="en-US"><head><meta charset="utf-8"><title>UAE PASS</title></head>' +
    '<body><main><p>Unable to continue sign-in.</p></main></body></html>',
    { status: 500, headers: {
      'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    } },
  );
}

export function createOutcomes(ctx: AuthConfig & AuthState, issueIdToken: ReturnType<typeof createOpenId>['issueIdToken']) {
  const { clientId, identityOrigin, appOrigin, now, exchanges, forgetAuthorization } = ctx;
  type ResumeRecord = {
    expiresAt: number;
    cancellation?: {
      callback: string; error: 'invalid_request' | 'login_required'; description: string;
      mode: 'query' | 'fragment' | 'form_post';
      state?: string;
    };
  };
  const resumes = new Map<string, ResumeRecord>();

  function rememberResume(id: string, record: ResumeRecord) {
    const time = now();
    for (const [key, resume] of resumes) {
      if (resume.expiresAt <= time) resumes.delete(key);
    }
    resumes.set(id, record);
  }

  function openIdSessionState(redirectUri: string, session: BrowserSession) {
    const salt = randomBytes(16).toString('base64url');
    const hash = createHash('sha256').update([clientId, new URL(redirectUri).origin, session.browserState, salt].join(' ')).digest('hex');
    return `${hash}.${salt}`;
  }

  function finishAuthorization(
    { returnState, responseMode, responseType, ...grant }: GrantRequest, session: BrowserSession, request: Request, cookie?: string,
  ) {
    if (responseType === 'device') {
      return authorizationRedirect(new URL(deniedDeviceAuthorizationPath, identityOrigin), {
        error: 'unauthorized_client', error_description: unauthorizedGrantDescription, ...returnState,
      }, cookie);
    }
    const responseParts = responseType.split(' ');
    const canIssue = responseType === 'none' || responseParts.includes('code');
    const openId = grant.scopes.includes('openid');
    const sendBrowserState = canIssue && openId && cookieValue(request, 'opbs') !== session.browserState;
    if (sendBrowserState && !cookie) session.browserState = randomUUID();
    const sessionState = openId ? { session_state: openIdSessionState(grant.redirectUri, session) } : {};
    function withBrowserStateCookie(response: Response) {
      if (sendBrowserState) {
        response.headers.append('Set-Cookie', `opbs=${session.browserState}; Path=/; Secure; SameSite=None`);
      }
      return response;
    }
    if (!canIssue) {
      return authorizationFragment(grant.redirectUri, {
        error: 'unauthorized_client',
        error_description: unauthorizedGrantDescription,
        ...(responseMode !== 'form_post' && sessionState), ...returnState,
      }, cookie);
    }
    const code = responseType === 'none' ? undefined : randomUUID();
    const { includeAuthTime, ...requestFields } = grant;
    const authorizedAt = now();
    const authTime = includeAuthTime ? { authTime: Math.floor(authorizedAt / 1000) } : {};
    if (code !== undefined) {
      const hasFrontIdToken = responseParts.includes('id_token');
      const freshAndroidIdTokenForm = grant.acr === mobileOnDevice && cookie !== undefined &&
        responseType === 'code id_token' && responseMode === 'form_post';
      exchanges.set(code, {
        ...requestFields, ...authTime, clientId, persona: session.persona,
        sessionId: session.id, expiresAt: authorizedAt + codeLifetimeMs,
        ...(hasFrontIdToken && { sessionClaims: freshAndroidIdTokenForm ? 'none' : 'isk' }),
      });
    }
    const codeField = code !== undefined ? { code } : {};
    if (responseType === 'code' || responseType === 'none') {
      const fields = { ...codeField, ...sessionState, ...returnState };
      if (responseMode === 'form_post') {
        return withBrowserStateCookie(authorizationFormPost(grant.redirectUri, { ...codeField, ...returnState, ...sessionState }, cookie));
      }
      if (responseMode === 'fragment') return withBrowserStateCookie(authorizationFragment(grant.redirectUri, fields, cookie));
      return withBrowserStateCookie(authorizationRedirect(new URL(grant.redirectUri), fields, cookie));
    }

    const scopes = [...new Set(grant.scopes)].sort();
    const bearer = responseParts.includes('token') ? issueAccessToken(ctx, session.persona, scopes) : undefined;
    const tokenFields = bearer ? { access_token: bearer.token.value, expires_in: String(bearer.expiresIn), token_type: 'Bearer' } : {};
    const idField = code !== undefined && responseParts.includes('id_token') ? { id_token: issueIdToken({
      code, persona: session.persona, scopes, sessionId: session.id, acr: grant.acr, includeNotBefore: false,
      ...authTime,
      ...(grant.nonce !== undefined && { nonce: grant.nonce }), ...(bearer && { accessToken: bearer.token.value }),
    }) } : {};
    if (responseMode === 'form_post') {
      return withBrowserStateCookie(authorizationFormPost(grant.redirectUri, {
        ...(bearer && { access_token: bearer.token.value }), ...codeField, ...(bearer && { scope: bearer.scope }),
        ...idField, ...returnState, ...(bearer && { token_type: 'Bearer', expires_in: String(bearer.expiresIn) }), ...sessionState,
      }, cookie));
    }
    return withBrowserStateCookie(authorizationFragment(grant.redirectUri, {
      ...tokenFields, ...idField, ...codeField, ...sessionState, ...returnState,
      ...(bearer && { scope: stagingMapKeys(grant.scopes).join('+') }),
    }, cookie));
  }

  function cancellationRedirect(authorization: Authorization, returnState = authorization.returnState) {
    const { redirect_uri, sp } = authorization.loginFields;
    return authorizationRedirect(new URL(redirect_uri), {
      ...returnState, error: 'cancelledOnApp', sp, crId: randomUUID(), tenantDomain: providerTenant,
    });
  }

  function resumeCancellation(id: string, authorization: Authorization, error: 'invalid_request' | 'login_required', description: string) {
    const { redirect_uri, response_mode, response_type } = authorization.loginFields;
    rememberResume(id, {
      expiresAt: authorization.expiresAt,
      cancellation: {
        callback: redirect_uri, error, description, ...authorization.returnState,
        mode: response_mode === 'form_post' ? 'form_post' : response_type.includes('token') ? 'fragment' : 'query',
      },
    });
    return authorizationRedirect(new URL(oauthAuthorizationPath, identityOrigin), { sessionDataKey: id });
  }

  function cancelAuthorization(id: string, authorization: Authorization, terminal?: FinalBrowserConfirmation) {
    forgetAuthorization(id, authorization, terminal);
    const declinedOnPhone = terminal === browserConfirmation.declineCompleted;
    if (!authorization.native && authorization.signingLogin &&
        (terminal === browserConfirmation.canceled || declinedOnPhone)) {
      return authorizationRedirect(new URL(signingLoginErrorPath, identityOrigin), {
        statusMsg: signingLoginCancelMessage, status: signingLoginCancelStatus,
        sp: authorization.loginFields.sp, crId: randomUUID(), tenantDomain: providerTenant,
      });
    }
    if (authorization.returnState.state !== undefined) return cancellationRedirect(authorization);
    const browserDescription = declinedOnPhone ? 'Authentication required' : 'Cancelled by user on UAE PASS web.';
    return resumeCancellation(id, authorization, declinedOnPhone ? 'login_required' : 'invalid_request',
      authorization.native ? 'CANCELLED_ON_MOBILE' : browserDescription);
  }

  function previousResume(id: string, consumeCancellation: boolean) {
    const record = resumes.get(id);
    if (!record) return;
    if (now() >= record.expiresAt) {
      resumes.delete(id);
      return;
    }
    if (!record.cancellation) return 'replayed';
    if (!consumeCancellation) return;
    const { callback, description, error, mode, state } = record.cancellation;
    delete record.cancellation;
    const returnState = state === undefined ? {} : { state };
    if (mode === 'form_post') {
      return authorizationFormPost(callback, { error, error_description: description, ...returnState });
    }
    const fields = {
      error_description: description, ...returnState, error, ...(error === 'invalid_request' && { error_uri: callback }),
    };
    return mode === 'fragment' ? authorizationFragment(callback, fields) : authorizationRedirect(new URL(callback), fields);
  }

  function redirectExpiredAuthorization(id: string, authorization: Authorization) {
    const { sp, tenantDomain } = authorization.loginFields;
    const target = new URL(retryPath, identityOrigin);
    target.search = String(new URLSearchParams([
      ['errorKey', randomUUID()],
      ['authFlowId', id],
      ['sp', sp],
      ['tenantDomain', tenantDomain],
      ['authFlowId', id],
    ]));
    authorization.retryUrl = target;
    return authorizationRedirect(target);
  }

  function providerErrorPage(details: SafeHtml = noHtml) {
    const response = page('Looks like something went wrong at our end.', details, appOrigin, 'login', { documentTitle: 'UAE PASS' });
    response.headers.set('Content-Type', 'text/html;charset=UTF-8');
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return response;
  }

  return { finishAuthorization, openIdSessionState, cancelAuthorization, cancellationRedirect, resumeCancellation, rememberResume,
    previousResume, redirectExpiredAuthorization, providerErrorPage };
}
