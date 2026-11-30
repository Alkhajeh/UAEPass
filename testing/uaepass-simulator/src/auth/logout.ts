import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { MIMEType, TextDecoder } from 'node:util';
import {
  commonAuthPath, gatewayQuery, identityLogoutPath, invalidLogoutHint, loggedOutPath, oauthErrorPath, oidcLogoutPagePath,
  providerTenant, retryPath, sandboxApplication, sessionCookie,
} from '../protocol/auth.js';
import { cookieValue, declaredCharset, found, jsonError, mediaType } from '../shared/http.js';
import type { AuthContext, BrowserSession } from '../types.js';
import type { createOpenId } from './openid.js';
import { authorizationRedirect, identitySessionCookie } from './outcomes.js';

const expiredIdentityCookie = 'Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:10 GMT; Path=/; Secure';
const expiredCommonAuthCookie = `commonAuthId=; ${expiredIdentityCookie}; HttpOnly; SameSite=None`;
const logoutMethods = 'HEAD, POST, GET, OPTIONS';
const invalidLogoutPathMethods = 'OPTIONS, GET, HEAD, POST';
const logoutPageSessionLifetimeMs = 30 * 60 * 1000;
const htmlConfirmationRanges = new Set(['text/html', 'text/*', 'application/*', '*/*']);
const xmlConfirmationRanges = new Set(['application/xhtml+xml', 'application/xml', 'text/xml']);

function confirmationUsesXhtml(accept: string | null) {
  let htmlQuality = -1;
  let xmlQuality = -1;
  for (const value of accept?.split(',') ?? []) {
    try {
      const range = new MIMEType(value);
      const quality = Number(range.params.get('q') ?? 1);
      if (!Number.isFinite(quality)) continue;
      if (htmlConfirmationRanges.has(range.essence)) htmlQuality = Math.max(htmlQuality, quality);
      if (xmlConfirmationRanges.has(range.essence)) xmlQuality = Math.max(xmlQuality, quality);
    } catch {
      continue;
    }
  }
  return xmlQuality > htmlQuality;
}

async function readOpenIdLogoutForm(request: Request) {
  const charset = declaredCharset(request.headers.get('Content-Type'));
  if (charset === null || /^utf-?8$/i.test(charset)) return new URLSearchParams(await request.text());

  let decoder: TextDecoder | undefined;
  if (charset && !/^(?:iso-8859-1|latin1)$/i.test(charset)) {
    try {
      decoder = new TextDecoder(charset, { ignoreBOM: true });
    } catch {
      // The provider falls back to Latin-1 for an unsupported form charset.
    }
  }
  const decode = (part: string) => {
    const bytes = Buffer.from(part.replace(/\+|%[0-9a-f]{2}/gi, value =>
      value === '+' ? ' ' : String.fromCharCode(Number.parseInt(value.slice(1), 16))), 'latin1');
    return decoder ? decoder.decode(bytes) : bytes.toString('latin1');
  };
  const body = Buffer.from(await request.arrayBuffer()).toString('latin1');
  const fields = new URLSearchParams();
  for (const entry of body.split('&')) {
    if (!entry) continue;
    const separator = entry.indexOf('=');
    const name = separator === -1 ? entry : entry.slice(0, separator);
    const value = separator === -1 ? '' : entry.slice(separator + 1);
    fields.append(decode(name), decode(value));
  }
  return fields;
}

// Logout: /idshub/logout → identity host /commonauth (clears the session) → provider sign-out → registered URI.
export function createLogout(ctx: AuthContext, verifiedIdTokenSubject: ReturnType<typeof createOpenId>['verifiedIdTokenSubject']) {
  const { origin, identityOrigin, clientId, logoutRedirectUris, sessionAttributes, browserSession, browserSessions, now } = ctx;
  const logoutPageSessions = new Map<string, number>();

  function logout(_request: Request, url: URL) {
    const target = new URL(identityLogoutPath, origin);
    target.search = gatewayQuery(url.searchParams).toString();
    return authorizationRedirect(new URL(commonAuthPath, identityOrigin), {
      commonAuthLogout: 'true', type: 'oauth2', commonAuthCallerPath: target.href,
    });
  }

  // /commonauth with commonAuthLogout=true.
  function commonAuthLogout(request: Request, fields: URLSearchParams) {
    const caller = fields.get('commonAuthCallerPath');
    if (caller === null) {
      return authorizationRedirect(new URL(retryPath, identityOrigin), { sp: '', tenantDomain: providerTenant, authFlowId: randomUUID() });
    }
    const target = caller === '' ? new URL('/', identityOrigin) : URL.canParse(caller, origin) ? new URL(caller, origin) : undefined;
    if (!target || (caller && (target.origin !== origin || target.pathname !== identityLogoutPath || target.username || target.password || target.hash))) {
      return jsonError(400, 'invalid_request');
    }
    const session = browserSession(request);
    if (!session) return authorizationRedirect(target);
    session.loggedOut = true;
    browserSessions.delete(session.id);
    const response = authorizationRedirect(target, {}, expiredCommonAuthCookie);
    response.headers.append('Set-Cookie', `${sessionCookie}=${sessionAttributes}; Max-Age=0`);
    return response;
  }

  async function finishLogout(request: Request, url: URL) {
    if (request.method === 'OPTIONS') {
      return withLogoutHeaders(request, new Response(logoutMethods, {
        headers: { Allow: logoutMethods, 'Content-Type': 'text/plain;charset=UTF-8' },
      }));
    }
    if (!['HEAD', 'GET', 'POST'].includes(request.method)) {
      return withLogoutHeaders(request, Response.json({ error: 'NotAllowedException' }, { status: 405, headers: { Allow: logoutMethods } }));
    }
    const form = request.method === 'POST' && mediaType(request)?.trim() === 'application/x-www-form-urlencoded'
      ? new URLSearchParams(await request.text()) : undefined;
    const redirectUri = url.searchParams.get('redirect_uri') ?? form?.get('redirect_uri');
    if (redirectUri && !logoutRedirectUris.has(redirectUri)) return jsonError(400, 'invalid_request');
    const response = redirectUri ? found(redirectUri) : new Response(null, { status: 302, headers: { Location: loggedOutPath } });
    return withLogoutHeaders(request, response, true);
  }

  function invalidLogoutPath(request: Request) {
    if (request.method === 'OPTIONS') {
      return withLogoutHeaders(request, new Response(null, { headers: { Allow: invalidLogoutPathMethods } }));
    }
    const headers = { 'Content-Type': 'text/html;charset=utf-8' };
    if (['GET', 'HEAD', 'POST'].includes(request.method)) {
      return withLogoutHeaders(request, new Response(null, { status: 400, headers }));
    }
    return withLogoutHeaders(request, new Response('<!doctype html><title>Method Not Allowed</title>', {
      status: 405, headers: { ...headers, Allow: invalidLogoutPathMethods },
    }));
  }

  function withLogoutHeaders(request: Request, response: Response, endSession = false) {
    const time = now();
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    response.headers.set('Pragma', 'no-cache');
    response.headers.set('Expires', new Date(time).toUTCString());
    const existing = cookieValue(request, 'JSESSIONID');
    const expiresAt = existing ? logoutPageSessions.get(existing) : undefined;
    if (existing && expiresAt !== undefined && expiresAt > time) {
      if (endSession) logoutPageSessions.delete(existing);
      return response;
    }

    const id = randomUUID();
    if (!endSession) {
      for (const [session, expiresAt] of logoutPageSessions) {
        if (expiresAt <= time) logoutPageSessions.delete(session);
      }
      logoutPageSessions.set(id, time + logoutPageSessionLifetimeMs);
    }
    response.headers.append('Set-Cookie',
      `JSESSIONID=${id}; Path=/trustedx-authserver/digitalid-idp/; Secure; HttpOnly; SameSite=None`);
    return response;
  }

  function loggedOut(request: Request) {
    const xhtml = confirmationUsesXhtml(request.headers.get('Accept'));
    const opening = xhtml ? '<html xmlns="http://www.w3.org/1999/xhtml" lang="en">' : '<!doctype html><html lang="en">';
    return withLogoutHeaders(request, new Response(
      opening + '<head><meta charset="utf-8" /><title>UAE PASS</title></head>' +
      '<body><main><p>Your session has been correctly finished.</p><footer>Powered by UAE PASS</footer></main></body></html>',
      { headers: { 'Content-Type': xhtml ? 'application/xhtml+xml;charset=UTF-8' : 'text/html;charset=UTF-8' } },
    ));
  }

  function endBrowserSession(response: Response, session: BrowserSession) {
    session.loggedOut = true;
    browserSessions.delete(session.id);
    response.headers.append('Set-Cookie', `opbs=; ${expiredIdentityCookie}; SameSite=None`);
    response.headers.append('Set-Cookie', expiredCommonAuthCookie);
    response.headers.append('Set-Cookie', `${sessionCookie}=${sessionAttributes}; Max-Age=0`);
    return response;
  }

  async function endOpenIdSession(request: Request, url: URL) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: { Allow: 'GET, HEAD, POST, TRACE, OPTIONS' } });
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { 'Set-Cookie': identitySessionCookie('/') } });
    }
    const fields = new URLSearchParams(url.search);
    if (request.method === 'POST' && mediaType(request)?.trim().toLowerCase() === 'application/x-www-form-urlencoded') {
      const body = await readOpenIdLogoutForm(request);
      for (const [name, value] of body) fields.append(name, value);
    }
    const state = fields.get('state');
    const hint = fields.get('id_token_hint');
    const requestedClientId = fields.get('client_id');
    const callback = fields.get('post_logout_redirect_uri');
    const session = browserSession(request);
    if (session && hint && verifiedIdTokenSubject(hint) === session.persona.profile.sub) {
      if (requestedClientId !== null && requestedClientId !== clientId) return jsonError(400, 'invalid_request');
      if (callback && !logoutRedirectUris.has(callback)) return jsonError(400, 'invalid_request');
      const target = callback ? new URL(callback) : new URL(oidcLogoutPagePath, identityOrigin);
      const response = authorizationRedirect(target, {
        ...(state && { state }), sp: sandboxApplication, crId: randomUUID(), tenantDomain: providerTenant,
      });
      return endBrowserSession(response, session);
    }
    if (hint && callback) {
      if (/^[\w-]+\.[\w-]+\.[\w-]*$/.test(hint)) {
        return new Response('<!doctype html><title>Internal Server Error</title><h1>Internal Server Error</h1>', {
          status: 500, headers: { 'Content-Type': 'text/html;charset=UTF-8', 'Set-Cookie': identitySessionCookie('/') },
        });
      }
      return authorizationRedirect(new URL(oauthErrorPath, identityOrigin), {
        oauthErrorCode: 'access_denied', oauthErrorMsg: invalidLogoutHint, crId: randomUUID(),
      });
    }
    if (session && !hint) {
      const response = authorizationRedirect(new URL(oidcLogoutPagePath, identityOrigin), {
        ...(state && { state }), crId: randomUUID(), tenantDomain: providerTenant,
      });
      return endBrowserSession(response, session);
    }
    return authorizationRedirect(new URL(oidcLogoutPagePath, identityOrigin), { ...(state && { state }), crId: randomUUID() });
  }

  function openIdLoggedOut(request: Request) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: { Allow: 'GET, HEAD, POST, OPTIONS' } });
    const headers = { 'Content-Type': 'text/html;charset=UTF-8' };
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
      return new Response('<!doctype html><html lang="en-US"><head><meta charset="utf-8"><title>Method Not Allowed</title></head>' +
        '<body><h1>Method Not Allowed</h1></body></html>', {
        status: 405, headers: { ...headers, Allow: 'GET, HEAD, POST, OPTIONS', 'Set-Cookie': identitySessionCookie('/authenticationendpoint') },
      });
    }
    return new Response(request.method === 'HEAD' ? null :
      '<!doctype html><html lang="en-US"><head><meta charset="utf-8"><title>UAE PASS</title></head>' +
      '<body><main><p>You have successfully logged out.</p></main></body></html>', {
      headers: { ...headers, 'Cache-Control': 'no-store, no-cache, must-revalidate, private' },
    });
  }

  return { logout, commonAuthLogout, finishLogout, invalidLogoutPath, loggedOut, endOpenIdSession, openIdLoggedOut };
}
