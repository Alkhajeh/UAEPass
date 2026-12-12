import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { identityBlankValue, providerTenant, sandboxApplication, tokenLifetimeSeconds } from '../protocol/auth.js';
import { allow, charsetStatus, identityCharsetFailure, jsonError, mediaType } from '../shared/http.js';
import type { AuthContext } from '../types.js';
import { accessTokenIsActive } from './state.js';

const gatewayChallenge = 'Bearer realm=stg-ids.uaepass.ae';
const invalidCredentials = 'Authorization failure. Authorization information was invalid or missing from your request.';
const malformedHeader = 'Error occurred while trying to authenticate. The Authorization header values are not defined correctly.';
const malformedCredentials = 'Error occurred while trying to authenticate. The auth user credentials are not defined correctly.';
const formMediaType = 'application/x-www-form-urlencoded';
const identityMethods = 'POST,GET,OPTIONS,HEAD';
const gatewayInputError = { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } };

function credentialError(authorization: string | null, clientId: string) {
  const unauthorized = (description: string) => ({ code: 401, description, message: 'Unauthorized' });
  if (authorization === 'Basic' || authorization?.startsWith('Basic  ')) return unauthorized(malformedHeader);
  if (authorization?.startsWith('Basic ')) {
    const credentials = authorization.slice('Basic '.length);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(credentials)) return unauthorized(malformedCredentials);
    const pair = Buffer.from(credentials, 'base64').toString('utf8');
    const separator = pair.indexOf(':');
    const username = pair.slice(0, separator);
    const secret = pair.slice(separator + 1);
    if (separator < 0 || identityBlankValue.test(username) || identityBlankValue.test(secret)) {
      return unauthorized(malformedCredentials);
    }
    if (username === clientId) {
      const filter = clientId.replaceAll('_', '\\_');
      return {
        code: 503, message: 'Forbidden',
        description: `Error occurred while trying to authenticate. Error while fetching users according to filter : ${filter} & max Item limit : 100`,
      };
    }
    return unauthorized(invalidCredentials);
  }
  if (authorization?.startsWith('Bearer ')) return unauthorized(invalidCredentials);
  return unauthorized('AuthenticationHandler not found.');
}

export function createIntrospection(
  { clientId, credentials, identityOrigin, now, tokens }: AuthContext, mode: 'gateway' | 'identity' = 'gateway',
) {
  const issuer = `${identityOrigin}${identityOrigin.startsWith('https://stg-ids.') ? ':443' : ''}/oauth2/token`;

  return async function introspect(request: Request, url: URL) {
    const query = url.searchParams;
    const contentType = mediaType(request);
    const normalizedType = contentType?.trim().toLowerCase();
    const charset = mode === 'identity' || normalizedType === formMediaType
      ? charsetStatus(request.headers.get('Content-Type')) : 'supported';
    let form: URLSearchParams | undefined;

    if (mode === 'gateway') {
      if (charset === 'empty') return new Response(null, { status: 500 });
      if (charset === 'unsupported') return new Response(null, gatewayInputError);
      let submittedTokens: Array<string | File> = [];
      let unreadableBody = false;
      if (request.body && normalizedType === 'multipart/form-data') {
        const fields = await request.formData().catch(() => undefined);
        submittedTokens = fields?.getAll('token') ?? [];
      } else if (request.body) {
        const body = await request.text();
        if (body && contentType === formMediaType) {
          form = new URLSearchParams(body);
          submittedTokens = form.getAll('token');
        } else {
          unreadableBody = body.length > 0;
        }
      }
      const hasToken = [...query.getAll('token'), ...submittedTokens].some(
        (token) => typeof token === 'string' && token.trim().length > 0,
      );
      if (unreadableBody || !hasToken) return new Response(null, gatewayInputError);
    }

    if (mode === 'identity' && request.method === 'OPTIONS') {
      if (charset === 'unsupported') return identityCharsetFailure(charset);
      return new Response(null, { headers: { Allow: identityMethods } });
    }
    const authorization = request.headers.get('Authorization');
    if (authorization !== credentials) {
      const error = credentialError(authorization, clientId);
      const { code, description, message } = error;
      return Response.json({ traceId: randomUUID(), code, description, message }, { status: code, headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        ...(code === 401 && { 'WWW-Authenticate': gatewayChallenge }),
      } });
    }

    if (mode === 'identity') {
      if (charset === 'unsupported') return identityCharsetFailure(charset);
      if (request.method !== 'POST') return allow(identityMethods);
    }
    if (normalizedType && normalizedType !== formMediaType) {
      return new Response(null, { status: 415 });
    }
    if (charset === 'empty') return identityCharsetFailure(charset);
    if (mode === 'identity' && request.body) {
      const body = await request.text();
      if (body) form = new URLSearchParams(body);
    }
    const presented = (form ?? query).get('token');
    if (!presented?.trim()) return jsonError(400, 'Invalid input');

    const token = tokens.get(`Bearer ${presented}`);
    if (!token || token.clientId !== clientId || !accessTokenIsActive(token, now())) return Response.json({ active: false });

    const { profile } = token.persona;
    const sub = profile.sub ?? profile.uuid;
    const exp = Math.floor(token.expiresAt / 1000);
    const iat = exp - tokenLifetimeSeconds;
    const scope = token.scopes.join(' ');
    return Response.json({
      sub,
      user_claims: { sub, acr: '', domain: 'digitalid-users', amr: '' },
      iss: issuer,
      active: true,
      token_type: 'Bearer',
      client_id: clientId,
      nbf: iat,
      ...(scope && { scope }),
      client_claims: {
        distinguished_name: sandboxApplication, name: sandboxApplication, sub: clientId,
        acr: '', domain: 'urn:safelayer:eidas:domain:oauth:client', amr: '',
      },
      exp,
      iat,
      username: `simulator-${sub}@${providerTenant}`,
    });
  };
}
