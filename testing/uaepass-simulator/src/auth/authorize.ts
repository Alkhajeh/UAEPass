import { randomUUID } from 'node:crypto';
import {
  approvalLifetimeMs, approvedResumeLifetimeMs, browserAcr, browserLoginContextLifetimeMs, browserLoginLifetimeMs, browserSsoIdleLifetimeMs,
  gatewayQuery, identityBlankValue, loginPath,
  mobileOnDevice, mobileWaitingPath, oauthAuthorizationPath,
  oauthErrorPath, oauthErrors, type OAuthErrorMessage,
  providerTenant, repeatedAuthorizationParameters, requestLifetimeMs, retryPath, sandboxApplication, sessionCookie,
} from '../protocol/auth.js';
import { signingSamlSsoPath } from '../protocol/signing.js';
import { gatewayAccessForbidden, hasRepeatedFields, identityServerError, jsonError, mediaType, negotiateIdentityResponse, singleValue } from '../shared/http.js';
import { html } from '../ui/html.js';
import { createFaceVerification } from './face-verification.js';
import { authorizationError, optionalQueryValue, readRequestedScopes, validateAuthorizationRequest } from './authorization-request.js';
import { createAuthorizationConsent } from './consent.js';
import type { createOpenId } from './openid.js';
import { authorizationFormPost, authorizationFragment, authorizationRedirect, postAuthenticationCookies, type GrantRequest } from './outcomes.js';
import { signInNotices } from './text.js';
import type { Authorization, AuthContext, BrowserAuthorization, LoginFields, SigningLocale } from '../types.js';

const formMediaType = 'application/x-www-form-urlencoded';
const forwardedAuthorizationFields = ['client_id', 'redirect_uri', 'response_type', 'state', 'scope', 'nonce', 'code_challenge',
  'code_challenge_method', 'acr_values', 'ui_locales', 'prompt', 'response_mode'];

function loginUrl(target: URL, source: URLSearchParams, fields: LoginFields, isPost: boolean) {
  const { sessionDataKey, relyingParty, type, sp, isSaaSApp, trx, authenticators, ...fieldsToSort } = fields;
  const query = new URLSearchParams(fieldsToSort);
  if (isPost) {
    for (const name of forwardedAuthorizationFields) {
      const value = source.get(name);
      if (value === null) query.delete(name);
      else query.set(name, value);
    }
  }
  if (fields.response_type === 'device' && !readRequestedScopes(fields.scope).includes('openid')) query.delete('tenantDomain');
  const reserved = new Set([
    ...Object.keys(fields), 'state', 'scope', 'nonce', 'code_challenge', 'code_challenge_method', 'ui_locales', 'prompt',
    'response_mode', 'trx', 'status', 'notice', 'username',
  ]);
  for (const name of new Set(source.keys())) {
    if (reserved.has(name)) continue;
    const value = optionalQueryValue(source, name);
    if (value !== undefined) query.set(name, value);
  }
  query.sort();
  for (const [name, value] of Object.entries({
    sessionDataKey, relyingParty, type, sp, isSaaSApp, ...(trx !== undefined && { trx }), authenticators,
  })) query.set(name, value);
  target.search = query.toString();
  return target;
}

function withPostAuthenticationCookies(response: Response) {
  const responseCookies = response.headers.getSetCookie();
  response.headers.delete('Set-Cookie');
  for (const value of [...postAuthenticationCookies(), ...responseCookies]) response.headers.append('Set-Cookie', value);
  return response;
}

// The authorization entry points: /idshub/authorize, /oauth2/authorize, and its error and retry pages.
export function createAuthorize(ctx: AuthContext, verifiedIdTokenSubject: ReturnType<typeof createOpenId>['verifiedIdTokenSubject']) {
  const {
    clientId, redirectOrigins, identityOrigin, now, sessionAttributes,
    rememberAuthorization, browserSessions, browserSession, activeAuthorization, forgetAuthorization,
    finishAuthorization, openIdSessionState, providerErrorPage, rememberResume, previousResume,
  } = ctx;
  const consent = createAuthorizationConsent(ctx);
  const face = createFaceVerification(ctx);

  function authorize(_request: Request, url: URL) {
    if (ctx.face && url.searchParams.getAll('client_id').includes(ctx.face.clientId) && hasRepeatedFields(url.searchParams)) {
      return new Response(null, { status: 400 });
    }
    const fields = ['scope', 'ui_locales', 'prompt', 'acr_values', 'response_type', 'client_id'];
    if (fields.some(name => url.searchParams.getAll(name).some(value => /[\t\n\r]/.test(value)))) {
      return gatewayAccessForbidden();
    }
    if (identityBlankValue.test(url.searchParams.get('client_id') ?? '')) return new Response(null, { status: 400 });
    const target = new URL(oauthAuthorizationPath, identityOrigin);
    target.search = gatewayQuery(url.searchParams).toString();
    return authorizationRedirect(target);
  }

  function rejectAuthorization(description: OAuthErrorMessage, status = 302, application?: string) {
    const target = new URL(oauthErrorPath, identityOrigin);
    target.search = new URLSearchParams({
      oauthErrorCode: oauthErrors[description], oauthErrorMsg: description, crId: randomUUID(), ...(application && { application }),
    }).toString();
    return new Response(null, { status, headers: { Location: target.href } });
  }

  async function oauthError(request: Request, url: URL) {
    const query = url.searchParams;
    const form = request.method === 'POST' && mediaType(request)?.trim().toLowerCase() === formMediaType
      ? new URLSearchParams(await request.text()) : undefined;
    const code = query.get('oauthErrorCode') ?? form?.get('oauthErrorCode');
    const description = query.get('oauthErrorMsg') ?? form?.get('oauthErrorMsg');
    if (typeof code !== 'string' || typeof description !== 'string') return providerErrorPage();
    return providerErrorPage(html`<details><summary>Need details about this error?</summary><p>${description}</p></details>`);
  }

  const acrRetryFields = (id: string) => ({ sp: sandboxApplication, tenantDomain: providerTenant, authFlowId: id });

  function oauthAuthorize(request: Request, url: URL) {
    if (request.method === 'POST' && mediaType(request)?.trim().toLowerCase() !== formMediaType) {
      return new Response(null, { status: 415 });
    }
    return negotiateIdentityResponse(request, 'text/html', () => processOAuthAuthorization(request, url));
  }

  async function processOAuthAuthorization(request: Request, url: URL) {
    const query = url.searchParams;
    const isPost = request.method === 'POST';
    const forwardsForm = isPost && request.headers.get('Content-Type') === formMediaType;
    const form = isPost ? new URLSearchParams(await request.text()) : undefined;
    if (ctx.face && form && (query.get('client_id') === ctx.face.clientId || form.get('client_id') === ctx.face.clientId) &&
        [...form.keys()].some(name => query.has(name))) {
      return new Response(null, { status: 400 });
    }
    if (form?.has('sessionDataKeyConsent')) return consent.submit(request, form) ?? rejectAuthorization('Invalid authorization request');
    if (hasRepeatedFields(query) || (form && hasRepeatedFields(form))) {
      const firstField = (name: string) => (forwardsForm ? form?.get(name) : null) ?? query.get(name);
      const firstCallback = firstField('redirect_uri');
      if (!firstCallback || !redirectOrigins.has(firstCallback)) return rejectAuthorization(repeatedAuthorizationParameters, 400);
      const state = firstField('state');
      return authorizationError(firstCallback, undefined, {
        error: 'invalid_request', error_description: repeatedAuthorizationParameters, ...(state && { state }),
      }, 400);
    }
    const searchParams = new URLSearchParams(query);
    if (form) {
      for (const [name, value] of form) if (!searchParams.has(name)) searchParams.set(name, value);
    }
    const visible = new URLSearchParams(query);
    if (forwardsForm && form) {
      for (const [name, value] of form) visible.set(name, value);
    }
    const redirectUri = singleValue(searchParams, 'redirect_uri');
    if (searchParams.has('sessionDataKey')) {
      const resume = singleValue(searchParams, 'sessionDataKey');
      if (resume) {
        const isGet = request.method === 'GET';
        const previous = previousResume(resume, isGet);
        if (previous === 'replayed') return rejectAuthorization('Invalid authorization request', 302, sandboxApplication);
        if (previous) return previous;
        const authorization = isGet ? activeAuthorization(resume) : undefined;
        if (authorization?.approved && (authorization.native || !authorization.signingLogin)) {
          return completeAuthorization(request, resume, authorization);
        }
      }
      return rejectAuthorization(searchParams.has('client_id') ? 'Session Timed Out' : 'Invalid authorization request');
    }
    const requestedClient = optionalQueryValue(searchParams, 'client_id');
    if (requestedClient === undefined) return rejectAuthorization('Invalid authorization request');
    if (identityBlankValue.test(requestedClient)) return rejectAuthorization('Client Id is not present in the authorization request');
    if (redirectUri === undefined) return rejectAuthorization('invalid.redirect.uri');
    if (ctx.face && requestedClient === ctx.face.clientId) {
      if (!ctx.face.redirectOrigins.has(redirectUri)) return rejectAuthorization('callback.not.match');
      return face.start(request.method, searchParams, requestedClient, redirectUri);
    }
    if (requestedClient !== clientId) return rejectAuthorization('application.not.found');
    if (!redirectOrigins.has(redirectUri)) return rejectAuthorization('callback.not.match');
    const authorization = validateAuthorizationRequest(request.method, searchParams, clientId, redirectUri);
    if (authorization instanceof Response) return authorization;
    const { state, scope, requestedScopes, openId, responseMode, responseType, tokenResponseType, errorMode,
      codeChallenge, codeChallengeMethod, prompt, prompts, nonce, includeAuthTime, invalidClaims } = authorization;
    const returnState = state === undefined ? {} : { state };
    const acr = singleValue(searchParams, 'acr_values');
    const requestedAcrs = acr?.split(' ') ?? [];
    const native = requestedAcrs.includes(mobileOnDevice);
    // Without acr_values, neither flow is requested.
    if (acr === undefined || (!native && !requestedAcrs.includes(browserAcr)) || (isPost && !visible.get('redirect_uri'))) {
      return authorizationRedirect(new URL(retryPath, identityOrigin), acrRetryFields(randomUUID()));
    }
    const forceAuth = prompt === 'login' || (prompts.includes('login') && prompts.includes('consent'));
    const consentQuery = prompts.includes('consent') ? gatewayQuery(searchParams).toString() : undefined;
    const existingSession = browserSession(request);
    const session = existingSession && existingSession.ssoExpiresAt > now() ? existingSession : undefined;
    const idTokenHint = optionalQueryValue(searchParams, 'id_token_hint');
    if (session && openId && prompt === 'none' && idTokenHint &&
        verifiedIdTokenSubject(idTokenHint) !== session.persona.profile.sub) {
      // The provider echoes simple malformed hints. Keep JWT-shaped values out of error locations.
      const hint = /^[A-Za-z0-9_-]{1,48}$/.test(idTokenHint) ? idTokenHint : '[redacted]';
      const description = `Request with 'id_token_hint=${hint}' but ID Token validation failed`;
      if (responseMode === 'form_post') {
        return withPostAuthenticationCookies(authorizationFormPost(redirectUri, {
          error: 'access_denied', error_description: description, ...returnState,
        }));
      }
      const error = {
        error: 'access_denied', error_description: `access_denied, ${description}`,
        session_state: openIdSessionState(redirectUri, session), ...returnState,
      };
      return withPostAuthenticationCookies(responseMode === 'fragment' || tokenResponseType ? authorizationFragment(redirectUri, error)
        : authorizationRedirect(new URL(redirectUri), error));
    }
    if (session && !forceAuth) {
      // In an active session these valid prompt spellings return without issuing a grant.
      if (consentQuery === undefined && prompts.length > 0 && prompt !== 'none' && prompt !== 'select_account') {
        if (responseMode === 'form_post' || responseType === 'device') return identityServerError();
        const fields = { ...(openId && { session_state: openIdSessionState(redirectUri, session) }), ...returnState };
        return withPostAuthenticationCookies(responseMode === 'fragment' || tokenResponseType ? authorizationFragment(redirectUri, fields)
          : authorizationRedirect(new URL(redirectUri), fields));
      }
      const grant = {
        redirectUri, returnState, responseMode, responseType, scopes: requestedScopes, nonce: nonce || undefined,
        codeChallenge: codeChallenge || undefined, includeAuthTime, invalidClaims, acr: native ? mobileOnDevice : browserAcr,
      };
      session.ssoExpiresAt = now() + browserSsoIdleLifetimeMs;
      return withPostAuthenticationCookies(consentQuery === undefined
        ? finishAuthorization(grant, session, request) : consent.start(grant, session, consentQuery));
    }
    if (prompt === 'none') {
      return withPostAuthenticationCookies(authorizationError(redirectUri, errorMode, {
        error: 'login_required', error_description: 'Authentication required', ...(state && { state }),
      }));
    }

    const id = randomUUID();
    const notice = singleValue(searchParams, 'notice');
    const locale = optionalQueryValue(visible, 'ui_locales');
    const loginFields: LoginFields = {
      client_id: clientId, redirect_uri: redirectUri, response_type: responseType,
      ...(state !== undefined && { state }),
      ...(scope !== undefined && { scope }),
      ...(nonce !== undefined && { nonce }),
      ...(codeChallenge !== undefined && { code_challenge: codeChallenge }),
      ...(codeChallengeMethod !== undefined && { code_challenge_method: codeChallengeMethod }),
      acr_values: acr,
      ...(locale !== undefined && { ui_locales: locale }),
      ...(prompt !== undefined && { prompt }),
      ...(responseMode !== undefined && { response_mode: responseMode }),
      authenticators: 'BasicAuthenticator:LOCAL', commonAuthCallerPath: oauthAuthorizationPath,
      forceAuth: String(forceAuth), isSaaSApp: 'false', passiveAuth: 'false', relyingParty: clientId,
      sessionDataKey: id, sp: sandboxApplication, tenantDomain: providerTenant, type: 'oauth2',
    };
    const started = now();
    const base = {
      returnState, scopes: requestedScopes, nonce: nonce || undefined, includeAuthTime, invalidClaims,
      ...(consentQuery !== undefined && { consentQuery }),
      notice: notice !== undefined && signInNotices.has(notice) ? notice : undefined,
      expiresAt: started + requestLifetimeMs,
    };
    if (native) {
      const nativeFields = Object.assign(loginFields, { trx: randomUUID() });
      rememberAuthorization({ ...base, native, loginFields: nativeFields, nativeDeadline: started + approvalLifetimeMs }, started);
      return authorizationRedirect(loginUrl(new URL(mobileWaitingPath, identityOrigin), visible, nativeFields, isPost));
    }
    const entryUrl = loginUrl(new URL(loginPath, identityOrigin), visible, loginFields, isPost);
    return startBrowserLogin({ ...base, loginFields, entryUrl }, started);
  }

  function startBrowserLogin(
    input: Omit<BrowserAuthorization, 'native' | 'expiresAt' | 'loginInteraction' | 'loginDeadline'>, started = now(),
  ) {
    rememberAuthorization({
      ...input, expiresAt: started + browserLoginContextLifetimeMs, native: false,
      loginInteraction: randomUUID(), loginDeadline: started + browserLoginLifetimeMs,
    }, started);
    return authorizationRedirect(input.entryUrl);
  }

  function startSigningLogin(callback: URL, relayState: string, locale: SigningLocale) {
    const loginFields: LoginFields = {
      client_id: clientId, redirect_uri: callback.href, response_type: 'none', acr_values: browserAcr,
      ui_locales: locale === 'ar-AE' ? 'ar' : 'en', authenticators: 'BasicAuthenticator:LOCAL', commonAuthCallerPath: signingSamlSsoPath,
      forceAuth: 'false', isSaaSApp: 'false', passiveAuth: 'false', relyingParty: 'trustedx',
      sessionDataKey: randomUUID(), sp: 'UAE PASS Single Sign On', tenantDomain: providerTenant, type: 'samlsso',
    };
    const entryUrl = new URL(loginPath, identityOrigin);
    const { commonAuthCallerPath, forceAuth, passiveAuth, tenantDomain, sessionDataKey, relyingParty, type, sp,
      isSaaSApp, authenticators } = loginFields;
    entryUrl.search = new URLSearchParams({
      RelayState: relayState, commonAuthCallerPath, forceAuth, passiveAuth, tenantDomain, sessionDataKey,
      relyingParty, type, sp, isSaaSApp, authenticators,
    }).toString();
    return startBrowserLogin({
      loginFields, entryUrl, returnState: { state: relayState }, scopes: [],
      nonce: undefined, includeAuthTime: false, invalidClaims: false, notice: undefined, signingLogin: true,
    });
  }

  function resumeSigningLogin(request: Request, url: URL) {
    const id = singleValue(url.searchParams, 'sessionDataKey');
    const authorization = id && activeAuthorization(id);
    if (request.method !== 'GET' || !id || url.searchParams.size !== 1 || !authorization ||
        authorization.native || !authorization.signingLogin || !authorization.approved) {
      return jsonError(400, 'invalid_request');
    }
    return completeAuthorization(request, id, authorization);
  }

  // A consumed approval establishes a fresh session before the provider return.
  function completeAuthorization(request: Request, id: string, authorization: Authorization) {
    const persona = authorization.native ? authorization.appResponse?.persona : authorization.approval?.persona;
    // Approval always follows choosing a persona.
    if (!persona) return jsonError(400, 'invalid_request');
    forgetAuthorization(id, authorization);
    rememberResume(id, { expiresAt: now() + approvedResumeLifetimeMs });
    const { returnState, scopes } = authorization;
    const signingLogin = !authorization.native && authorization.signingLogin && returnState.state
      ? { relayState: returnState.state, response: randomUUID() } : undefined;
    const session = {
      id: randomUUID(), browserState: randomUUID(), persona, ssoExpiresAt: now() + browserSsoIdleLifetimeMs,
      ...(signingLogin && { signingLogin }),
    };
    const previous = browserSession(request);
    if (previous) browserSessions.delete(previous.id);
    browserSessions.set(session.id, session);
    const cookie = `${sessionCookie}=${session.id}${sessionAttributes}`;
    if (signingLogin) {
      return authorizationFormPost(authorization.loginFields.redirect_uri, {
        SAMLResponse: signingLogin.response, RelayState: signingLogin.relayState,
      }, cookie);
    }
    const grant: GrantRequest = {
      redirectUri: authorization.loginFields.redirect_uri, returnState, scopes, nonce: authorization.nonce,
      includeAuthTime: authorization.includeAuthTime, invalidClaims: authorization.invalidClaims,
      responseType: authorization.loginFields.response_type,
      responseMode: authorization.loginFields.response_mode, acr: authorization.native ? mobileOnDevice : browserAcr,
      codeChallenge: authorization.loginFields.code_challenge || undefined,
    };
    return authorization.consentQuery === undefined
      ? finishAuthorization(grant, session, request, cookie) : consent.start(grant, session, authorization.consentQuery, cookie);
  }

  function retryAuthorization(_request: Request, url: URL) {
    // Prune the authorization if the retry page is its last request.
    activeAuthorization(url.searchParams.get('authFlowId') ?? undefined);
    return providerErrorPage();
  }

  return { authorize, faceDecision: face.decide, oauthAuthorize, oauthError, retryAuthorization, startSigningLogin, resumeSigningLogin, consentPage: consent.view };
}
