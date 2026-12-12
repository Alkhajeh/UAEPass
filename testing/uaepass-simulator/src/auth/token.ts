import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { minimumRemainingCodeValidityMs, pkceValue, tokenClientChallenge, tokenLifetimeSeconds, unauthorizedGrantDescription } from '../protocol/auth.js';
import { allow, charsetStatus, type Fields, hasRepeatedFields, identityCharsetFailure, jsonError, mediaType, negotiateIdentityResponse, singleValue } from '../shared/http.js';
import type { AuthConfig, AuthContext, AuthState, Persona } from '../types.js';
import type { createOpenId } from './openid.js';
import { accessTokenIsActive } from './state.js';

const identityGrantParameters = new Map<string, readonly string[]>([
  ['authorization_code', ['code', 'redirect_uri']],
  ['client_credentials', []],
  ['refresh_token', ['refresh_token']],
  ['password', ['password', 'username']],
  ['urn:ietf:params:oauth:grant-type:saml2-bearer', ['assertion']],
  ['urn:ietf:params:oauth:grant-type:jwt-bearer', ['assertion']],
  ['urn:ietf:params:oauth:grant-type:device_code', ['device_code']],
  ['ascertia_account_registration', ['scope', 'correlationId', 'uuid']],
  ['uaepass_recovery', ['scope', 'flowId', 'uuid']],
  ['uaepass_pt', ['signature', 'scope', 'certificate', 'id', 'deviceId', 'nonce']],
  ['uaepass_bio_recovery', ['bioHash', 'trxId', 'uuid', 'flowType']],
  ['uaepass', ['signature', 'scope', 'certificate', 'id', 'deviceId', 'nonce']],
  ['uaepass_test', ['uuid']],
  ['account_switch', ['tenant-domain', 'token', 'username']],
  ['uaepass_web_registration', ['trxId', 'uuid']],
]);

function oauthTokenError(status: number, error: string, description: string) {
  return Response.json({ error_description: description, error }, { status });
}

function malformedBasicCredentials(description = 'Invalid Basic authorization header') {
  // Staging sends diagnostics as text with this JSON media type.
  return new Response(description, { status: 500, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
}

function readJsonParameters(text: string): URLSearchParams {
  const fields = new URLSearchParams();
  const value: unknown = JSON.parse(text.trim() ? text : '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fields;
  const data = value as Record<string, unknown>;

  // Keep the top-level name occurrences because JSON.parse alone discards duplicates.
  let depth = 0;
  for (const [token, quotedName, colon] of text.matchAll(/("(?:[^"\\]|\\[\s\S])*")\s*(:)?|[{}\[\]]/g)) {
    if (quotedName === undefined) depth += token === '{' || token === '[' ? 1 : -1;
    else if (depth === 1 && colon) {
      const key = JSON.parse(quotedName) as string;
      const item = data[key];
      const parameter = item == null ? '' : typeof item === 'object' ? JSON.stringify(item) : String(item);
      fields.append(key, parameter);
    }
  }
  return fields;
}

export function issueAccessToken(ctx: AuthConfig & AuthState, persona: Persona, scopes: string[], clientId = ctx.clientId) {
  const { now, tokens, activeTokens } = ctx;
  const scope = scopes.join(' ');
  const currentTime = now();
  let forPersona = activeTokens.get(persona);
  if (!forPersona) {
    forPersona = new Map();
    activeTokens.set(persona, forPersona);
  }
  const key = JSON.stringify([clientId, scope]);
  let token = forPersona.get(key);
  if (!token || !accessTokenIsActive(token, currentTime)) {
    if (token) tokens.delete(`Bearer ${token.value}`);
    token = { value: randomUUID(), clientId, persona, scopes, expiresAt: currentTime + tokenLifetimeSeconds * 1000 };
    forPersona.set(key, token);
    tokens.set(`Bearer ${token.value}`, token);
  }
  return { token, scope, expiresIn: Math.floor((token.expiresAt - currentTime) / 1000) };
}

// The gateway and the identity host consume the same codes and issue tokens from the same state.
export function createTokenEndpoint(
  ctx: AuthContext, issueIdToken: ReturnType<typeof createOpenId>['issueIdToken'], mode: 'gateway' | 'identity' = 'gateway',
) {
  const { clientId, clientSecret, credentials, now, exchanges } = ctx;
  const identity = mode === 'identity';

  function rejectTokenClient(description: string) {
    const response = oauthTokenError(401, 'invalid_client', description);
    response.headers.set('WWW-Authenticate', tokenClientChallenge);
    return response;
  }

  function exchangeClientFailure(authorization: string | null, fields: Fields): Response | undefined {
    if (authorization === credentials) return undefined;
    let providedClient = singleValue(fields, 'client_id');
    let providedSecret = singleValue(fields, 'client_secret');
    if (authorization) {
      const credential = authorization.startsWith('Basic ') ? authorization.slice('Basic '.length) : undefined;
      if (authorization === 'Basic' || (credential !== undefined && (credential.length < 3 || /^[^ ]+ /.test(credential)))) {
        return new Response('<!doctype html><title>Unauthorized</title><h1>Unauthorized</h1>', {
          status: 401, headers: { 'Content-Type': 'text/html;charset=utf-8' },
        });
      }
      if (!/^basic\b/i.test(authorization)) {
        if (providedClient && authorization.includes(' ')) return malformedBasicCredentials('Illegal base64 character 20');
        if (!providedClient) return rejectTokenClient('Unsupported Client Authentication Method!');
      }
      const parts = /^([A-Za-z0-9+/]+)(=*)$/.exec(credential ?? '');
      if (!parts) return malformedBasicCredentials();
      const [, digits = '', padding = ''] = parts;
      const remainder = digits.length % 4;
      if (remainder === 1) return malformedBasicCredentials('Last unit does not have enough valid bits');
      if (padding && padding.length !== (4 - remainder) % 4) {
        return malformedBasicCredentials('Input byte array has wrong 4-byte ending unit');
      }
      const decoded = Buffer.from(digits, 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      if (separator < 1) return rejectTokenClient('Unsupported Client Authentication Method!');
      providedClient = decoded.slice(0, separator);
      providedSecret = decoded.slice(separator + 1);
    }
    if (!providedClient) return rejectTokenClient('Unsupported Client Authentication Method!');
    if (providedClient !== clientId) {
      const label = /^[a-z0-9_.-]{1,120}$/i.test(providedClient) ? providedClient : 'unregistered';
      return rejectTokenClient(`A valid OAuth client could not be found for client_id: ${label}`);
    }
    if (!providedSecret) return rejectTokenClient('Unsupported Client Authentication Method!');
    if (providedSecret !== clientSecret) return rejectTokenClient('Client credentials are invalid.');
  }

  async function exchange(request: Request, url: URL) {
    const type = mediaType(request);
    const contentType = request.headers.get('Content-Type');
    const formEncoded = type === 'application/x-www-form-urlencoded';
    const jsonEncoded = type === 'application/json';
    const multipart = !identity && type === 'multipart/form-data';
    if (identity) {
      if (!formEncoded && !jsonEncoded) {
        return oauthTokenError(400, 'invalid_request', 'Bad request content type. Expecting: application/x-www-form-urlencoded or application/json');
      }
      const charset = charsetStatus(contentType);
      if (charset !== 'supported') return identityCharsetFailure(charset);
    }

    let form: Fields = new URLSearchParams();
    const missingBoundary = multipart && !/;\s*boundary\s*=\s*(?:"[^"]+"|[^;"\s]+)/i.test(contentType ?? '');
    if (request.body && missingBoundary) {
      if ((await request.arrayBuffer()).byteLength > 0) {
        return Response.json({
          details: 'The gateway could not parse the multipart body without a boundary.',
          stack: 'UAE PASS Simulator gateway',
        }, { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
      }
    } else if (request.body && (formEncoded || multipart)) {
      try {
        form = await request.formData();
      } catch {
        // The gateway still reads its query fields when the multipart body cannot be parsed.
      }
    }
    let fields = form;
    if (identity && jsonEncoded) {
      try {
        fields = readJsonParameters(await request.text());
      } catch {
        return oauthTokenError(400, 'invalid_request', 'Malformed or unsupported request payload');
      }
    }
    const query = url.searchParams;
    if (!identity) {
      const grants = [...query.getAll('grant_type'), ...form.getAll('grant_type')];
      if (grants.length !== 1) return jsonError(400, 'Bad grant type');
      if (grants[0] === 'client_credentials') return jsonError(400, 'Bad scope');
      if (grants[0] !== 'authorization_code') return jsonError(400, 'Bad grant type');
      if (!formEncoded && !multipart && request.body && (await request.arrayBuffer()).byteLength > 0) {
        return new Response(null, { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    }
    if (hasRepeatedFields(query) || hasRepeatedFields(fields)) {
      return oauthTokenError(400, 'invalid_request', 'Invalid request with repeated parameters.');
    }

    const grantType = query.get('grant_type') ?? fields.get('grant_type');
    const code = query.get('code') ?? fields.get('code');
    const requestedRedirect = query.get('redirect_uri') ?? fields.get('redirect_uri');
    if (identity) {
      if (!grantType) return oauthTokenError(400, 'invalid_request', 'Missing grant_type parameter value');
      const required = typeof grantType === 'string' ? identityGrantParameters.get(grantType) : undefined;
      if (!required) return oauthTokenError(400, 'invalid_request', 'Unsupported grant_type value');
      const missing = required.filter((name) => !(query.get(name) ?? fields.get(name)));
      if (missing.length > 0) return oauthTokenError(400, 'invalid_request', 'Missing parameters: ' + missing.join(' '));
    }

    // Only the gateway accepts query credentials. The gateway still prefers the entire form pair when supplied.
    const credentialFields = identity || form.has('client_id') || form.has('client_secret') ? form : query;
    const authorization = request.headers.get('Authorization');
    const face = ctx.face && authorization === ctx.face.credentials ? ctx.face : undefined;
    const invalidClient = face ? undefined : exchangeClientFailure(authorization, credentialFields);
    if (invalidClient) return invalidClient;
    if (identity && grantType !== 'authorization_code') {
      return oauthTokenError(400, 'unauthorized_client', unauthorizedGrantDescription);
    }

    if (typeof code !== 'string' || !code) {
      if (form.get('code')) return oauthTokenError(400, 'invalid_request', 'Missing parameters: code');
      const response = jsonError(400, 'invalid_request', 'missingAuthzCode');
      response.headers.set('Expires', new Date(now()).toUTCString());
      return response;
    }
    if (!requestedRedirect) return oauthTokenError(400, 'invalid_request', 'Missing parameters: redirect_uri');
    const grant = exchanges.get(code);
    if (!grant || grant.clientId !== (face?.clientId ?? clientId)) {
      return oauthTokenError(400, 'invalid_grant', 'Invalid authorization code received from token request');
    }
    if (grant.disposition === 'inactive') {
      return oauthTokenError(400, 'invalid_grant', 'Inactive authorization code received from token request');
    }
    // Model staging's early exchange cutoff with a one-second minimum remaining validity.
    if (grant.disposition === 'revoked' || grant.expiresAt - now() < minimumRemainingCodeValidityMs) {
      return oauthTokenError(400, 'invalid_grant', 'Expired or Revoked authorization code received from token request');
    }
    if (requestedRedirect !== grant.redirectUri) {
      grant.disposition = 'revoked';
      return oauthTokenError(400, 'invalid_grant', 'Callback url mismatch');
    }
    if (grant.codeChallenge) {
      const verifier = query.get('code_verifier') ?? fields.get('code_verifier');
      if (typeof verifier !== 'string' || !verifier) {
        grant.disposition = 'revoked';
        return oauthTokenError(400, 'invalid_grant', 'Empty PKCE code_verifier sent. This authorization code requires a PKCE verification to obtain an access token.');
      }
      if (!pkceValue.test(verifier)) {
        grant.disposition = 'revoked';
        return oauthTokenError(400, 'invalid_grant', 'Code verifier used is not up to RFC 7636 specifications.');
      }
      if (createHash('sha256').update(verifier).digest('base64url') !== grant.codeChallenge) {
        grant.disposition = 'revoked';
        return oauthTokenError(400, 'invalid_grant', 'PKCE validation failed');
      }
    }
    grant.disposition = 'inactive';
    if (grant.invalidClaims) {
      const response = jsonError(500, 'server_error', 'Internal Server Error.');
      response.headers.set('WWW-Authenticate', tokenClientChallenge);
      return response;
    }
    const { persona } = grant;
    const scopes = [...new Set(grant.scopes)].sort();
    const openId = scopes.includes('openid');
    const { token, scope, expiresIn } = issueAccessToken(ctx, persona, scopes, grant.clientId);
    const success = identity ? { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } } : undefined;
    if (openId) {
      const idToken = issueIdToken({ accessToken: token.value, code, persona, scopes, sessionId: grant.sessionId, acr: grant.acr,
        ...(grant.sessionClaims !== undefined && { sessionClaims: grant.sessionClaims }),
        ...(grant.nonce !== undefined && { nonce: grant.nonce }),
        ...(grant.authTime !== undefined && { authTime: grant.authTime }),
      });
      return Response.json({ access_token: token.value, scope, id_token: idToken, token_type: 'Bearer', expires_in: expiresIn }, success);
    }
    return Response.json({ access_token: token.value, ...(scope && { scope }), token_type: 'Bearer', expires_in: expiresIn }, success);
  }

  if (!identity) return exchange;
  return (request: Request, url: URL) => {
    const methods = 'POST,GET,OPTIONS,HEAD';
    if (request.method === 'OPTIONS') return new Response(null, { headers: { Allow: methods } });
    if (request.method !== 'POST') return allow(methods);
    const type = mediaType(request)?.trim().toLowerCase();
    if (type !== 'application/x-www-form-urlencoded' && type !== 'application/json') return new Response(null, { status: 415 });
    return negotiateIdentityResponse(request, 'application/json', () => exchange(request, url));
  };
}
