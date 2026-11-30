import { profileForScopes } from '../personas.js';
import { mediaType } from '../shared/http.js';
import type { AuthContext } from '../types.js';
import { accessTokenIsActive } from './state.js';

const formType = 'application/x-www-form-urlencoded';
const bearerPrefix = 'Bearer ';

async function gatewayWithoutBearer(request: Request): Promise<Response> {
  const contentType = request.headers.get('Content-Type');
  const headers = new Headers();
  if (contentType) headers.set('Content-Type', contentType);
  const body = await request.arrayBuffer();
  if (body.byteLength === 0) return new Response(null, { status: 204, headers });
  const type = mediaType(request);
  if (type === formType || type === 'multipart/form-data') {
    return Response.json({
      details: 'The gateway could not process the request without bearer authorization.',
      stack: 'UAE PASS Simulator gateway',
    }, { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
  }
  // The standalone provider and playground share an origin. Keep reflected documents inert.
  headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
  return new Response(body, { headers });
}

async function gatewayBearerToken(request: Request): Promise<string | Response> {
  const authorization = request.headers.get('Authorization');
  if (authorization === null) return gatewayWithoutBearer(request);
  const [scheme, accessToken, ...extra] = authorization.split(/\s+/);
  const headers = { 'Content-Type': 'application/json' };
  if (scheme?.toLowerCase() !== 'bearer') return new Response(null, { status: 401, headers });
  if (!accessToken || extra.length) return new Response(null, { status: 400, headers });
  if (!authorization.startsWith(bearerPrefix)) return userInfoError(400, 'Bearer token missing');
  return authorization.slice(bearerPrefix.length);
}

function userInfoError(status: 400 | 401, description: string, challenge = false): Response {
  const error = status === 400 ? 'invalid_request' : 'invalid_token';
  return Response.json({ error_description: description, error }, {
    status, ...(challenge && { headers: { 'WWW-Authenticate': `Bearer error="${error}"` } }),
  });
}

async function identityBearerToken(request: Request): Promise<string | Response> {
  const authorization = request.headers.get('Authorization');
  if (authorization !== null) {
    return authorization.startsWith(bearerPrefix) ? authorization.slice(bearerPrefix.length)
      : userInfoError(400, 'Bearer token missing', true);
  }
  if (!request.headers.has('Content-Type')) return userInfoError(400, 'Authorization or Content-Type header is missing', true);
  if (request.method !== 'POST') return userInfoError(400, 'Authorization header is missing', true);
  if (mediaType(request)?.trim() !== formType) return userInfoError(400, 'Content-Type header is wrong', true);
  const [token, ...duplicates] = new URLSearchParams(await request.text()).getAll('access_token');
  if (token === '' && duplicates.length === 0) {
    // Match the response class without exposing the identity server's error page internals.
    return new Response('<!doctype html><title>Internal Server Error</title><h1>Internal Server Error</h1>', {
      status: 500, headers: { 'Content-Type': 'text/html;charset=utf-8' },
    });
  }
  return token ?? '';
}

// Both UserInfo routes return the persona's profile and the claims for the token's scopes.
export function createUserInfo({ now, tokens }: AuthContext, endpoint: 'gateway' | 'identity' = 'gateway') {
  return async function userInfo(request: Request) {
    const identity = endpoint === 'identity';
    const accessToken = await (identity ? identityBearerToken(request) : gatewayBearerToken(request));
    if (accessToken instanceof Response) return accessToken;
    const token = tokens.get(`Bearer ${accessToken}`);
    if (!token || !accessTokenIsActive(token, now())) {
      return userInfoError(401, 'Access token validation failed', identity);
    }
    return Response.json(profileForScopes(token.persona, token.scopes),
      identity ? { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } } : undefined);
  };
}
