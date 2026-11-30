import { createAuthentication } from './auth/index.js';
import { signingSamlSsoPath, validationPath } from './protocol/signing.js';
import { createSigning } from './signing/index.js';
import type { QualifiedApprovalOutcome, VerificationOutcome } from './types.js';

export interface AuthRegistration {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  logoutRedirectUri: string;
  /** Seconds the browser waits for phone approval, from 1 to 300. Defaults to 300. */
  browserWaitSeconds?: number;
}

export interface SigningRegistration {
  clientId: string;
  clientSecret: string;
  finishCallbackUrl: string;
}

export interface SimulatorOptions {
  auth: AuthRegistration;
  signing: SigningRegistration;
  /** Extra exact callbacks accepted with the same credentials. */
  additionalCallbacks?: {
    signIn?: readonly string[];
    logout?: readonly string[];
    signing?: readonly string[];
  };
  /** The staging provider origin, or a localhost origin for the standalone server. */
  origin?: string;
  now?: () => number;
  verificationOutcome?: VerificationOutcome;
  qualifiedApprovalOutcome?: QualifiedApprovalOutcome;
  onRequest?: (request: SimulatorRequest) => void;
}

/** A summary of one handled request. */
export interface SimulatorRequest {
  method: string;
  pathname: string;
  status: number;
  soapAction?: string;
}

export interface UaePassSimulator {
  origins: readonly string[];
  handle(request: Request): Promise<Response>;
}

export const providerOrigin = 'https://stg-id.uaepass.ae';
export const identityProviderOrigin = 'https://stg-ids.uaepass.ae';

function callbackOrigin(value: string): string {
  const url = new URL(value);
  if (url.hostname !== 'localhost' || !['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password || url.hash) {
    throw new TypeError('Use localhost callbacks for the UAE PASS Simulator.');
  }
  return url.origin;
}

function callbackOrigins(primary: string, additional: readonly string[] = []) {
  return new Map([primary, ...additional].map((callback) => [callback, callbackOrigin(callback)]));
}

export function createUaePassSimulator({
  auth, signing, additionalCallbacks = {}, origin = providerOrigin, now = Date.now, verificationOutcome = 'valid',
  qualifiedApprovalOutcome = 'approve', onRequest,
}: SimulatorOptions): UaePassSimulator {
  if (!['valid', 'invalid', 'wrong-signer'].includes(verificationOutcome)) {
    throw new TypeError('Choose a supported simulated verification outcome.');
  }
  if (!['approve', 'reject-once'].includes(qualifiedApprovalOutcome)) {
    throw new TypeError('Choose approve or reject-once for Qualified approval.');
  }
  if (origin !== providerOrigin && callbackOrigin(origin) !== origin) {
    throw new TypeError('Use a localhost origin for the standalone UAE PASS Simulator.');
  }

  const logoutRedirectUris = new Set([auth.logoutRedirectUri, ...(additionalCallbacks.logout ?? [])]);
  logoutRedirectUris.forEach(callbackOrigin);
  const identityOrigin = origin === providerOrigin ? identityProviderOrigin : origin;
  const origins = Object.freeze([...new Set([origin, identityOrigin])]);
  const authentication = createAuthentication({
    ...auth, origin, identityOrigin, appOrigin: callbackOrigin(auth.redirectUri), now,
    redirectOrigins: callbackOrigins(auth.redirectUri, additionalCallbacks.signIn), logoutRedirectUris,
  });
  const handleSigning = createSigning({
    ...signing,
    finishCallbackOrigins: callbackOrigins(signing.finishCallbackUrl, additionalCallbacks.signing),
    providerOrigin: origin,
    now,
    verificationOutcome,
    qualifiedApprovalOutcome,
    browserSession: authentication.browserSession,
    startSigningLogin: authentication.startSigningLogin,
    identityOrigin,
  });
  return {
    origins,
    async handle(request) {
      const url = new URL(request.url);
      if (!origins.includes(url.origin)) return new Response(null, { status: 404 });

      const signingHost = url.origin === origin || (url.origin === identityOrigin && url.pathname === signingSamlSsoPath);
      const response = await authentication.handle(request, url) ??
        (signingHost ? await handleSigning(request, url) : new Response(null, { status: 404 }));
      if (onRequest) {
        const action = url.pathname === validationPath ? request.headers.get('SOAPAction') : null;
        onRequest({
          method: request.method, pathname: url.pathname, status: response.status,
          ...((action === 'Update' || action === 'Verify') && { soapAction: action }),
        });
      }
      return request.method === 'HEAD' ? new Response(null, response) : response;
    },
  };
}
