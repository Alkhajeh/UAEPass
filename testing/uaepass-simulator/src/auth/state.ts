import { browserConfirmation, browserTerminalLifetimeMs, minimumRemainingAccessTokenValidityMs, type FinalBrowserConfirmation } from '../protocol/auth.js';
import type { AccessToken, Authorization, BrowserSession, CodeGrant, Persona } from '../types.js';

// In-memory authentication state for one simulator instance.

export function accessTokenIsActive(token: AccessToken, now: number) {
  return token.expiresAt - now > minimumRemainingAccessTokenValidityMs;
}

export function createAuthState(now: () => number) {
  const authorizations = new Map<string, Authorization>();
  const browserTransactions = new Map<string, { authorizationId: string; expiresAt: number; terminal?: FinalBrowserConfirmation }>();
  const exchanges = new Map<string, CodeGrant>();
  /** Authorization header value to token. */
  const tokens = new Map<string, AccessToken>();
  /** The live token for each persona, client and scope. */
  const activeTokens = new WeakMap<Persona, Map<string, AccessToken>>();
  const browserSessions = new Map<string, BrowserSession>();

  function browserSession(request: Request): BrowserSession | undefined {
    const id = request.headers.get('Cookie')?.match(/(?:^|;\s*)uaepass_simulator_session=([a-f0-9-]+)(?:;|$)/)?.[1];
    return id === undefined ? undefined : browserSessions.get(id);
  }

  function forgetAuthorization(
    id: string, authorization: Authorization,
    terminal: FinalBrowserConfirmation | undefined = authorization.approved ? browserConfirmation.completed : undefined,
  ) {
    authorizations.delete(id);
    const { trx } = authorization.loginFields;
    if (trx === undefined) return;
    const transaction = browserTransactions.get(trx);
    const finished = now();
    if (transaction && terminal && finished < transaction.expiresAt) {
      transaction.terminal = terminal;
      transaction.expiresAt = finished + browserTerminalLifetimeMs;
    } else {
      browserTransactions.delete(trx);
    }
  }

  function activeAuthorization(id: string | undefined): Authorization | undefined {
    if (id === undefined) return undefined;
    const authorization = authorizations.get(id);
    if (authorization && now() >= authorization.expiresAt) {
      forgetAuthorization(id, authorization);
      return undefined;
    }
    return authorization;
  }

  function rememberAuthorization(authorization: Authorization, started: number) {
    for (const [id, pending] of authorizations) {
      if (pending.expiresAt <= started) forgetAuthorization(id, pending);
    }
    authorizations.set(authorization.loginFields.sessionDataKey, authorization);
  }

  return {
    browserTransactions, exchanges, tokens, activeTokens, browserSessions,
    browserSession, forgetAuthorization, activeAuthorization, rememberAuthorization,
  };
}
