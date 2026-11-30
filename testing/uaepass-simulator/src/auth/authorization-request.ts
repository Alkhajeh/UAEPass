import { isAuthorizationResponseType } from '../protocol/auth.js';
import { singleValue } from '../shared/http.js';
import { readOpenIdClaims } from './claims.js';
import { authorizationFormPost, authorizationRedirect } from './outcomes.js';

const supportedPrompts = new Set(['none', 'login', 'consent', 'select_account']);

export function readRequestedScopes(scope: string | undefined) {
  // The identity host treats Unicode spaces as part of the scope value.
  return scope?.split(/[ \t\n\v\f\r]+/).filter(Boolean) ?? [];
}

/** Preserves explicit empty values for optional query fields. */
export function optionalQueryValue(query: URLSearchParams, name: string): string | undefined {
  return query.get(name) ?? undefined;
}

function parseMaxAge(value: string): bigint | undefined {
  const decimalDigit = /^\p{Decimal_Number}$/u;
  // The identity host parses UTF-16 digits while retaining the original value in the request.
  const normalized = value.replace(/[^\x00-\x7f]/g, (digit) => {
    if (!decimalDigit.test(digit)) return digit;
    const code = digit.charCodeAt(0);
    let first = code;
    while (decimalDigit.test(String.fromCharCode(first - 1))) first--;
    return String((code - first) % 10);
  });
  if (!/^[+-]?\d+$/.test(normalized)) return;
  const seconds = BigInt(normalized);
  if (seconds >= -(2n ** 63n) && seconds < 2n ** 63n) return seconds;
}

export function authorizationError(
  redirectUri: string, responseMode: string | undefined,
  { error, error_description, state }: { error: string; error_description: string; state?: string },
  status = 302,
): Response {
  if (responseMode === 'form_post') {
    return authorizationFormPost(redirectUri, { error, error_description, ...(state !== undefined && { state }) });
  }
  const callback = new URL(redirectUri);
  const fields = { error_description, ...(state !== undefined && { state }), error };
  if (responseMode === 'fragment') {
    callback.hash = new URLSearchParams(fields).toString();
    return authorizationRedirect(callback, {}, undefined, status);
  }
  return authorizationRedirect(callback, fields, undefined, status);
}

// The identity endpoint reports the first failed check in this order.
export function validateAuthorizationRequest(method: string, searchParams: URLSearchParams, clientId: string, redirectUri: string) {
  const state = optionalQueryValue(searchParams, 'state');
  const responseMode = optionalQueryValue(searchParams, 'response_mode');
  const responseType = singleValue(searchParams, 'response_type');
  const tokenResponseType = isAuthorizationResponseType(responseType) && /(?:^| )(?:id_token|token)(?: |$)/.test(responseType);
  const validationErrorMode = tokenResponseType ? 'fragment' : 'query';
  const errorMode = responseMode === 'form_post' ? responseMode : validationErrorMode;
  const reject = (
    error: 'invalid_request' | 'invalid_request_object' | 'invalid_request_uri',
    description: string, mode = errorMode,
  ) => authorizationError(redirectUri, mode, { error, error_description: description, ...(state && { state }) });
  if (!isAuthorizationResponseType(responseType)) {
    return reject('invalid_request', `${responseType ? 'Invalid' : 'Missing'} response_type parameter value`);
  }
  if (method === 'HEAD') return reject('invalid_request', 'Method not correct.');
  const scope = optionalQueryValue(searchParams, 'scope');
  const requestedScopes = readRequestedScopes(scope);
  const openId = requestedScopes.includes('openid');
  if (!openId) {
    if (responseType.startsWith('code ')) {
      return reject('invalid_request', `Request with 'client_id' = '${clientId}' has 'response_type' for 'hybrid flow'; but 'openid' scope not found.`);
    }
    if (responseType.includes('id_token')) {
      return reject('invalid_request', "'response_type' contains 'id_token'; but 'openid' scope not found.");
    }
  }
  const rawMaxAge = optionalQueryValue(searchParams, 'max_age');
  const maxAge = rawMaxAge ? parseMaxAge(rawMaxAge) : 0n;
  if (maxAge === undefined) {
    return reject('invalid_request', 'Invalid max_age parameter value sent in the authorization request.', validationErrorMode);
  }
  const hasAge = maxAge !== 0n;
  const { invalidClaims, authTimeRequested } = readOpenIdClaims(openId ? optionalQueryValue(searchParams, 'claims') : undefined, hasAge);
  const includeAuthTime = openId && (hasAge || authTimeRequested);
  if (openId) {
    const requestObject = singleValue(searchParams, 'request');
    const requestUri = singleValue(searchParams, 'request_uri');
    if (requestObject && requestUri) {
      return reject('invalid_request_uri', 'Both request and request_uri parameters can not be associated with the same authorization request.', validationErrorMode);
    }
    if (requestUri) return reject('invalid_request_uri', 'Unable to build the OIDC Request Object from:request_uri', validationErrorMode);
    if (requestObject) return reject('invalid_request_object', 'No Valid JWT is found for the Request Object.', validationErrorMode);
  }
  const codeChallenge = optionalQueryValue(searchParams, 'code_challenge');
  const codeChallengeMethod = optionalQueryValue(searchParams, 'code_challenge_method');
  if (codeChallenge !== undefined) {
    if (codeChallengeMethod === undefined || codeChallengeMethod === 'plain') {
      return reject('invalid_request', 'This application does not support "plain" transformation algorithm.', validationErrorMode);
    }
    if (codeChallengeMethod !== 'S256') return reject('invalid_request', 'Unsupported PKCE Challenge Method', validationErrorMode);
    // Staging measures the trimmed challenge but preserves its original value in the login URL.
    if (codeChallenge.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').length !== 43) {
      return reject('invalid_request', 'Code challenge used is not up to RFC 7636 specifications.', validationErrorMode);
    }
  }
  const prompt = optionalQueryValue(searchParams, 'prompt');
  const prompts = prompt?.split(/[ \t\n\v\f\r]+/).filter(Boolean) ?? [];
  if (prompts.includes('none') && prompts.length > 1) {
    return reject('invalid_request', "Invalid prompt variable combination. The value 'none' cannot be used with others prompts. Prompt: ", validationErrorMode);
  }
  if (prompts.some((value) => !supportedPrompts.has(value))) {
    return reject('invalid_request', 'Invalid prompt variables passed with the authorization request', validationErrorMode);
  }
  const nonce = optionalQueryValue(searchParams, 'nonce');
  if (responseType.includes('id_token') && !nonce?.trim()) {
    return reject('invalid_request', "'response_type' contains 'id_token'; but 'nonce' parameter not found");
  }
  return {
    state, scope, requestedScopes, openId, responseMode, responseType, tokenResponseType, errorMode,
    codeChallenge, codeChallengeMethod, prompt, prompts, nonce, includeAuthTime, invalidClaims,
  };
}
