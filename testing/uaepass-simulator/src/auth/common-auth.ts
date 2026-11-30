import { randomUUID } from 'node:crypto';
import { loginButton, missingAuthContextFields, retryPath } from '../protocol/auth.js';
import type { AuthContext } from '../types.js';
import type { createBrowserLogin } from './browser-login.js';
import type { createLogout } from './logout.js';
import type { createNative } from './native.js';
import { jsonError, mediaType, singleValue } from '../shared/http.js';
import { authorizationRedirect, identitySessionCookie } from './outcomes.js';

// /commonauth is the identity host's shared form target. It routes logout, account
// submission, the browser approval result, and the native app result.
interface CommonAuthDependencies {
  activeAuthorization: AuthContext['activeAuthorization'];
  identityOrigin: string;
  browserLogin: ReturnType<typeof createBrowserLogin>;
  native: ReturnType<typeof createNative>;
  commonAuthLogout: ReturnType<typeof createLogout>['commonAuthLogout'];
}

export function createCommonAuth({ activeAuthorization, identityOrigin, browserLogin, native, commonAuthLogout }: CommonAuthDependencies) {
  function missingContext(request: Request) {
    const referrer = request.headers.get('Referer');
    const page = referrer && URL.canParse(referrer) ? new URL(referrer) : undefined;
    const query = page?.origin === identityOrigin ? page.search.slice(1) : '';
    // Staging copies the encoded referrer values and then encodes them again for the redirect.
    const sp = /(?:^|&)sp=([^&]*)/.exec(query)?.[1];
    const tenantDomain = /(?:^|&)tenantDomain=([^&]*)/.exec(query)?.[1];
    return authorizationRedirect(new URL(retryPath, identityOrigin), {
      ...missingAuthContextFields, ...(sp && { sp }), crId: randomUUID(), ...(tenantDomain && { tenantDomain }),
    });
  }

  return async function commonAuth(request: Request, url: URL) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: { Allow: 'GET, POST, HEAD, OPTIONS' } });
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { 'Set-Cookie': identitySessionCookie('/') } });
    }
    const type = mediaType(request)?.trim().toLowerCase();
    const form = request.method === 'POST' && type === 'application/x-www-form-urlencoded' && request.body
      ? await request.formData() : undefined;
    const fields = new URLSearchParams(url.search);
    for (const [name, value] of form ?? []) {
      if (typeof value === 'string') fields.append(name, value);
    }
    const logout = fields.get('commonAuthLogout');
    if (fields.has('type') && logout !== null) {
      if (logout.toLowerCase() === 'true') return commonAuthLogout(request, fields);
      const retry = new URL(retryPath, identityOrigin);
      retry.searchParams.set('crId', randomUUID());
      return new Response('<!doctype html><title>HTTP Status 500</title><h1>Internal Server Error</h1>', {
        status: 500, headers: { Location: retry.href, 'Content-Type': 'text/html;charset=UTF-8' },
      });
    }
    if (!form) return missingContext(request);
    const contextIds = form.getAll('sessionDataKey');
    if (contextIds.length > 1) {
      return contextIds.some(id => typeof id === 'string' && activeAuthorization(id))
        ? jsonError(400, 'invalid_request') : missingContext(request);
    }
    const id = singleValue(form, 'sessionDataKey');
    const authorization = activeAuthorization(id);
    if (id === undefined || !authorization) return missingContext(request);
    if (authorization.approved) return jsonError(400, 'invalid_request');
    if (authorization.native) return native.completeNativeAuthorization(form, id, authorization);
    if (form.has(loginButton) || (authorization.signingLogin && form.has('iid'))) {
      return browserLogin.submitLogin(request, form, id, authorization);
    }
    return browserLogin.resumeAuthorization(form, id, authorization);
  };
}
