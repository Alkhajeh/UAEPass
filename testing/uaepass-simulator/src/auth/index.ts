import { randomUUID } from 'node:crypto';
import {
  approvalLifetimeMs, approvalPath, authorizationPath, browserPhonePath, commonAuthPath, exchangePath, faceDecisionPath, identityLogoutPath, introspectionPath,
  loggedOutPath, loginContextPath, loginPath, logoutPath, mobileWaitingPath, nativeDecisionPath, oauthAuthorizationPath,
  oauthConsentPath, oauthErrorPath, oauthIntrospectionPath, oauthTokenPath, oauthUserInfoPath, oidcConsentPath, oidcLogoutPagePath, oidcLogoutPath,
  requestLifetimeMs, retryPath, signingLoginCancelMessage, signingLoginCancelStatus, signingLoginErrorPath, transactionStatusPath, userInfoPath,
} from '../protocol/auth.js';
import { signingSamlSsoPath } from '../protocol/signing.js';
import {
  allow, basicCredentials, charsetStatus, gatewayAccessForbidden, identityCharsetFailure, negotiateIdentityResponse,
  providerAccessDenied, singleValue,
} from '../shared/http.js';
import type { AuthConfig, AuthContext, AuthState, Handler } from '../types.js';
import { html } from '../ui/html.js';
import { createRouter, methods } from '../shared/router.js';
import { fingerprintImage, fingerprintPath } from '../ui/page.js';
import { createAuthorize } from './authorize.js';
import { createBrowserLogin } from './browser-login.js';
import { createCommonAuth } from './common-auth.js';
import { createIntrospection } from './introspect.js';
import { loginContext } from './login-context.js';
import { createLogout } from './logout.js';
import { createNative } from './native.js';
import {
  createOpenId, legacyOpenidDiscoveryPath, openidDiscoveryPath, openidJwksPath,
  restrictedOpenIdPaths,
} from './openid.js';
import { createOutcomes, identitySessionCookie } from './outcomes.js';
import { createAuthState } from './state.js';
import { createTokenEndpoint } from './token.js';
import { createUserInfo } from './userinfo.js';

function gatewayGet(handler: Handler) {
  const allowed = ['HEAD', 'GET', 'OPTIONS'];
  const allow = allowed.join(', ');
  return methods(allowed, (request: Request, url: URL) => request.method === 'OPTIONS'
    ? new Response(allow, { headers: { Allow: allow, 'Content-Type': 'text/plain;charset=UTF-8' } })
    : handler(request, url));
}

function identityEndpoint(methods: readonly string[], handler: Handler): Handler {
  const advertisedMethods = 'POST,GET,OPTIONS,HEAD';
  return (request, url) => {
    if (request.method === 'OPTIONS') return new Response(null, { headers: { Allow: advertisedMethods } });
    return methods.includes(request.method) ? handler(request, url) : allow(advertisedMethods);
  };
}

function identityMetadata(handler: Handler): Handler {
  return identityEndpoint(['GET', 'HEAD'], (request, url) => negotiateIdentityResponse(request, 'application/json', () => handler(request, url)));
}

const corsMethods = ['HEAD', 'DELETE', 'POST', 'GET', 'OPTIONS', 'PUT', 'PATCH'];
const gatewayBrowserHeaders = ['Origin', 'Access-Control-Request-Method', 'Access-Control-Request-Headers'];
const gatewayBrowserPaths = new Set([exchangePath, introspectionPath, userInfoPath]);
const identityBrowserPaths = new Set([
  oauthAuthorizationPath, openidDiscoveryPath, legacyOpenidDiscoveryPath, openidJwksPath, oidcLogoutPath,
  oauthTokenPath, oauthIntrospectionPath, oauthUserInfoPath, loginPath, loginContextPath,
]);
const identityCharsetPaths = new Set([
  oauthAuthorizationPath, oauthTokenPath, oauthUserInfoPath, openidDiscoveryPath, legacyOpenidDiscoveryPath, openidJwksPath,
]);
const authPathsWithTrailingSlash = new Set([
  authorizationPath, exchangePath, userInfoPath, logoutPath, introspectionPath,
  oauthAuthorizationPath, oauthTokenPath, oauthUserInfoPath, oauthIntrospectionPath, oidcLogoutPath,
  openidDiscoveryPath, legacyOpenidDiscoveryPath, openidJwksPath, commonAuthPath, loginContextPath, transactionStatusPath,
]);
const authenticationPagePaths = [loginPath, approvalPath, mobileWaitingPath, retryPath, oauthErrorPath,
  oauthConsentPath, oidcConsentPath, oidcLogoutPagePath, signingLoginErrorPath];

function canonicalAuthPath(path: string) {
  if (!path.endsWith('/')) return path;
  const withoutSlash = path.slice(0, -1);
  return authPathsWithTrailingSlash.has(withoutSlash) ? withoutSlash : path;
}

export function handlesRegisteredAppOrigin(path: string) {
  path = canonicalAuthPath(path);
  return path === authorizationPath || path === logoutPath || gatewayBrowserPaths.has(path) || identityBrowserPaths.has(path);
}

function dispatchAuth(request: Request, url: URL, handler: Handler) {
  if (identityCharsetPaths.has(url.pathname) && charsetStatus(request.headers.get('Content-Type')) === 'unsupported') {
    return identityCharsetFailure('unsupported');
  }
  return handler(request, url);
}

async function identityBrowserOrigin(request: Request, url: URL, handler: Handler, origin: string) {
  const requestedMethod = request.headers.get('Access-Control-Request-Method');
  if (request.method === 'OPTIONS' && requestedMethod && corsMethods.includes(requestedMethod)) {
    const headers = new Headers({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': corsMethods.join(', '),
      Vary: 'Origin',
    });
    const requestedHeaders = request.headers.get('Access-Control-Request-Headers');
    if (requestedHeaders) headers.set('Access-Control-Allow-Headers', requestedHeaders);
    return new Response(null, { headers });
  }
  const response = await dispatchAuth(request, url, handler);
  const introspectionCredentialError = url.pathname === oauthIntrospectionPath && [401, 503].includes(response.status);
  if (!introspectionCredentialError) {
    response.headers.set('Access-Control-Allow-Origin', '*');
    response.headers.set('Access-Control-Allow-Credentials', 'true');
  }
  return response;
}

async function gatewayBrowserOrigin(request: Request, url: URL, handler: Handler) {
  const response = await handler(request, url);
  for (const header of gatewayBrowserHeaders) {
    const value = request.headers.get(header);
    if (value !== null) response.headers.set(header, value);
  }
  return response;
}

function createIdentityPageCookies(now: () => number) {
  const sessions = new Map<string, { expiresAt: number; path: string | undefined }>();
  return (request: Request, response: Response, renew = false, path?: string) => {
    const time = now();
    const supplied = /(?:^|;\s*)JSESSIONID=([^;]+)/.exec(request.headers.get('Cookie') ?? '')?.[1];
    const session = supplied ? sessions.get(supplied) : undefined;
    const replacesNativeWaitingSession = path === retryPath && session?.path === mobileWaitingPath;
    if (!renew && session && session.expiresAt > time && !replacesNativeWaitingSession) return;
    for (const [id, { expiresAt }] of sessions) {
      if (expiresAt <= time) sessions.delete(id);
    }
    const id = randomUUID();
    sessions.set(id, { expiresAt: time + requestLifetimeMs, path });
    response.headers.set('Set-Cookie', identitySessionCookie('/authenticationendpoint', id));
  };
}

function createIdentityServlet(setPageCookie: ReturnType<typeof createIdentityPageCookies>) {
  return function identityServlet(
    handler: Handler, { page = false, vary = false, renew }: {
      page?: boolean; vary?: boolean; renew?: (url: URL, response: Response) => boolean;
    } = {},
  ): Handler {
    const advertised = page ? 'GET, HEAD, POST, OPTIONS' : 'GET, HEAD, POST, TRACE, OPTIONS';
    const cookiePath = page ? '/authenticationendpoint' : '/';
    return async (request, url) => {
      if (request.method === 'OPTIONS') return new Response(null, { headers: { Allow: advertised } });
      if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
        const headers = { 'Set-Cookie': identitySessionCookie(cookiePath) };
        return page ? new Response('<!doctype html><p>HTTP method not supported.</p>', {
          status: 405, headers: { ...headers, Allow: advertised, 'Content-Type': 'text/html;charset=UTF-8' },
        }) : new Response(null, { status: 405, headers });
      }
      const response = await handler(request, url);
      if (page && response.headers.get('Content-Type')?.startsWith('text/html')) {
        if (vary) response.headers.set('Vary', 'accept-encoding');
        setPageCookie(request, response, renew?.(url, response), url.pathname);
      }
      return response;
    };
  };
}

export interface AuthenticationOptions {
  face?: AuthConfig['face'];
  clientId: string;
  clientSecret: string;
  redirectOrigins: ReadonlyMap<string, string>;
  logoutRedirectUris: ReadonlySet<string>;
  origin: string;
  identityOrigin: string;
  now: () => number;
  browserWaitSeconds?: number;
}

export function createAuthentication({
  face, clientId, clientSecret, redirectOrigins, logoutRedirectUris, origin, identityOrigin, now,
  browserWaitSeconds = approvalLifetimeMs / 1000,
}: AuthenticationOptions) {
  if (!Number.isInteger(browserWaitSeconds) || browserWaitSeconds < 1 || browserWaitSeconds * 1000 > approvalLifetimeMs) {
    throw new RangeError('Set browserWaitSeconds to a whole number from 1 to 300.');
  }
  // The simulator shares its synthetic session across the two intercepted staging hosts.
  const sessionDomain = identityOrigin === origin ? '' : '; Domain=uaepass.ae';
  const authCtx: AuthConfig & AuthState = {
    clientId, clientSecret, redirectOrigins, logoutRedirectUris, origin, identityOrigin, now, browserWaitSeconds,
    ...(face && { face }),
    credentials: basicCredentials(clientId, clientSecret),
    sessionAttributes: `; Path=/; HttpOnly; SameSite=Lax${origin.startsWith('https:') ? '; Secure' : ''}${sessionDomain}`,
    ...createAuthState(now),
  };
  const openId = createOpenId({ identityOrigin, clientId, now });
  const ctx: AuthContext = Object.assign(authCtx, createOutcomes(authCtx, openId.issueIdToken));

  const authorize = createAuthorize(ctx, openId.verifiedIdTokenSubject);
  const browserLogin = createBrowserLogin(ctx);
  const native = createNative(ctx);
  const logout = createLogout(ctx, openId.verifiedIdTokenSubject);
  const commonAuth = createCommonAuth({ ...ctx, browserLogin, native, commonAuthLogout: logout.commonAuthLogout });
  const exchange = createTokenEndpoint(ctx, openId.issueIdToken);
  const setPageCookie = createIdentityPageCookies(now);
  const identityServlet = createIdentityServlet(setPageCookie);
  const browserOrigins = new Set(redirectOrigins.values());
  face?.redirectOrigins.forEach(origin => browserOrigins.add(origin));
  for (const callback of logoutRedirectUris) browserOrigins.add(new URL(callback).origin);

  const get = ['GET'];
  const getOrPost = ['GET', 'POST'];
  // Staging's token and UserInfo endpoints answer every method, so they check credentials, not methods.
  const apiRoutes = createRouter<Handler>([
    [authorizationPath, gatewayGet(authorize.authorize)],
    [exchangePath, exchange],
    [introspectionPath, createIntrospection(ctx)],
    [userInfoPath, createUserInfo(ctx)],
    [logoutPath, gatewayGet(logout.logout)],
    [identityLogoutPath, logout.finishLogout],
    [loggedOutPath, logout.loggedOut],
    [identityLogoutPath + '/', logout.invalidLogoutPath],
    [loggedOutPath + '/', logout.invalidLogoutPath],
  ]);
  const missingAuthenticationPage: Handler = (request) => {
    const response = new Response('<!doctype html><title>UAE PASS</title><p>Page not found.</p>', {
      status: 404, headers: { 'Content-Type': 'text/html;charset=UTF-8' },
    });
    setPageCookie(request, response);
    return response;
  };
  const identityRoutes = createRouter<Handler>([
    ...authenticationPagePaths.map((path): [string, Handler] => [path + '/', missingAuthenticationPage]),
    [oauthAuthorizationPath, identityEndpoint(['GET', 'HEAD', 'POST'], authorize.oauthAuthorize)],
    [openidDiscoveryPath, identityMetadata(openId.discovery)],
    [legacyOpenidDiscoveryPath, identityMetadata(openId.discovery)],
    [openidJwksPath, identityMetadata(openId.jwks)],
    [oidcLogoutPath, logout.endOpenIdSession],
    [oidcLogoutPagePath, request => {
      const response = logout.openIdLoggedOut(request);
      if (response.ok && request.method !== 'OPTIONS') setPageCookie(request, response);
      return response;
    }],
    ...restrictedOpenIdPaths.map((path): [string, Handler] => [path, providerAccessDenied]),
    [oauthTokenPath, createTokenEndpoint(ctx, openId.issueIdToken, 'identity')],
    [oauthIntrospectionPath, createIntrospection(ctx, 'identity')],
    [oauthUserInfoPath, identityEndpoint(['GET', 'HEAD', 'POST'], createUserInfo(ctx, 'identity'))],
    [commonAuthPath, commonAuth],
    [loginPath, identityServlet(browserLogin.login, {
      page: true, vary: true, renew: url => {
        const authorization = ctx.activeAuthorization(singleValue(url.searchParams, 'sessionDataKey'));
        return !authorization || (!authorization.native && authorization.approval !== undefined);
      },
    })],
    [approvalPath, identityServlet(browserLogin.approveSignIn, { page: true, vary: true, renew: (_url, response) => !response.ok })],
    [retryPath, identityServlet(authorize.retryAuthorization, { page: true })],
    [signingLoginErrorPath, identityServlet((_request, url) => ctx.providerErrorPage(
      singleValue(url.searchParams, 'status') === signingLoginCancelStatus &&
      singleValue(url.searchParams, 'statusMsg') === signingLoginCancelMessage
        ? html`<p>${signingLoginCancelMessage}</p>` : undefined,
    ), { page: true })],
    [loginContextPath, identityServlet(loginContext)],
    [transactionStatusPath, identityServlet((request, url) => request.method === 'POST'
      ? new Response('<!doctype html><title>Error 500</title>', { status: 500, headers: {
        'Content-Type': 'text/html;charset=UTF-8', 'Set-Cookie': identitySessionCookie('/'),
      } }) : browserLogin.transactionStatus(request, url))],
    [faceDecisionPath, methods(['POST'], authorize.faceDecision)],
    [browserPhonePath, methods(['POST'], browserLogin.browserDecision)],
    [mobileWaitingPath, identityServlet(native.mobileWaiting, {
      page: true, vary: true, renew: (url, response) => url.searchParams.has('status') || !response.ok,
    })],
    [nativeDecisionPath, methods(getOrPost, native.nativeDecision)],
    [oauthErrorPath, identityServlet(authorize.oauthError, { page: true })],
    [oauthConsentPath, identityServlet(authorize.consentPage, { page: true, vary: true })],
    [oidcConsentPath, identityServlet(authorize.consentPage, { page: true, vary: true })],
  ]);
  const fingerprint = methods(get, fingerprintImage);

  return {
    browserSession: ctx.browserSession,
    startSigningLogin: authorize.startSigningLogin,
    handle(request: Request, url: URL): Promise<Response> | Response | undefined {
      if (url.pathname === fingerprintPath) return fingerprint(request);
      if (url.origin === identityOrigin && url.pathname === signingSamlSsoPath && url.searchParams.has('sessionDataKey')) {
        return authorize.resumeSigningLogin(request, url);
      }
      const path = canonicalAuthPath(url.pathname);
      const onGateway = url.origin === origin;
      const gatewayRoute = apiRoutes(path);
      const identityRoute = identityRoutes(path);
      const route = (onGateway && gatewayRoute) || (url.origin === identityOrigin && identityRoute);
      if (!route) {
        if ((!gatewayRoute && !identityRoute) || path.startsWith('/_simulator/')) return;
        const pagePath = path.endsWith('/') ? path.slice(0, -1) : path;
        return onGateway && (pagePath === approvalPath || pagePath === mobileWaitingPath)
          ? gatewayAccessForbidden() : providerAccessDenied();
      }
      const routeUrl = path === url.pathname ? url : new URL(path + url.search, url.origin);
      const source = request.headers.get('Origin');
      if (source && browserOrigins.has(source)) {
        if (identityBrowserPaths.has(path)) return identityBrowserOrigin(request, routeUrl, route.handler, source);
        if (gatewayBrowserPaths.has(path)) return gatewayBrowserOrigin(request, routeUrl, route.handler);
      }
      return dispatchAuth(request, routeUrl, route.handler);
    },
  };
}
