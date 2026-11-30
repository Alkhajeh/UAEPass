import { Buffer } from 'node:buffer';
import { createHash, createPrivateKey, randomUUID, sign, verify, X509Certificate } from 'node:crypto';
import stagingMetadata from '../../fixtures/staging-openid-metadata.json' with { type: 'json' };
import syntheticSigning from '../../fixtures/openid-synthetic-signing.json' with { type: 'json' };
import { profileForScopes } from '../personas.js';
import { browserAcr, deniedDeviceAuthorizationPath, tokenLifetimeSeconds } from '../protocol/auth.js';
import type { Persona } from '../types.js';

export const openidDiscoveryPath = '/oauth2/token/.well-known/openid-configuration';
export const legacyOpenidDiscoveryPath = '/oauth2/oidcdiscovery/.well-known/openid-configuration';
export const openidJwksPath = '/oauth2/jwks';
export const restrictedOpenIdPaths = [
  '/oidc/checksession',
  '/oauth2/device_authorize',
  '/oauth2/revoke',
  '/api/identity/oauth2/dcr/v1.1/register',
  deniedDeviceAuthorizationPath,
] as const;

const issuerPath = '/oauth2/token';
const stagingIssuerOrigin = stagingMetadata.issuer.slice(0, -issuerPath.length);
const stagingIdentityOrigin = new URL(stagingIssuerOrigin).origin;

const [certificateDer] = syntheticSigning.certificates;
if (!certificateDer) throw new Error('The synthetic OpenID signing certificate is missing.');
const certificate = new X509Certificate(Buffer.from(certificateDer, 'base64'));
const signingKey = createPrivateKey({
  key: Buffer.from(syntheticSigning.privateKeyPkcs8, 'base64'), format: 'der', type: 'pkcs8',
});
const { kty, n, e } = certificate.publicKey.export({ format: 'jwk' });
const digest = createHash('sha256').update(certificate.raw).digest();
const hexDigest = Buffer.from(digest.toString('hex'), 'ascii');
// Staging encodes the lowercase hex fingerprint, and appends five framing bytes for the key ID.
const x5t = hexDigest.toString('base64url');
const kid = Buffer.concat([hexDigest, digest.subarray(0, 5)]).toString('base64url');
const header = { x5t, kid, alg: 'RS256' };
const publicKeys = { keys: [{
  kty, 'x5t#S256': x5t, e, use: 'sig', kid, x5c: syntheticSigning.certificates, alg: header.alg, n,
}] };

interface OpenIdOptions {
  identityOrigin: string;
  clientId: string;
  now: () => number;
}

interface IdTokenInput {
  accessToken?: string;
  code: string;
  persona: Persona;
  scopes: readonly string[];
  nonce?: string;
  sessionId: string;
  sessionClaims?: 'isk' | 'none';
  acr?: string;
  amr?: readonly string[];
  subject?: string;
  includeNotBefore?: boolean;
  authTime?: number;
}

function halfHash(value: string): string {
  return createHash('sha256').update(value, 'ascii').digest().subarray(0, 16).toString('base64url');
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function createOpenId({ identityOrigin, clientId, now }: OpenIdOptions) {
  const issuerOrigin = identityOrigin === stagingIdentityOrigin ? stagingIssuerOrigin : identityOrigin;
  const issuer = issuerOrigin + issuerPath;
  const discoveryMetadata = Object.fromEntries(Object.entries(stagingMetadata).map(([key, value]) => [
    key, typeof value === 'string' && value.startsWith(stagingIssuerOrigin + '/')
      ? issuerOrigin + value.slice(stagingIssuerOrigin.length)
      : value,
  ]));

  function issueIdToken({
    accessToken, code, persona, scopes, nonce, sessionId, sessionClaims, acr = browserAcr,
    amr = ['UaepassAuthenticatorV2'], subject = persona.profile.sub, includeNotBefore = true, authTime,
  }: IdTokenInput): string {
    const issuedAt = Math.floor(now() / 1000);
    const payload = {
      ...profileForScopes(persona, scopes),
      ...(sessionClaims !== 'none' && { isk: createHash('sha256').update(sessionId).digest('hex') }),
      ...(accessToken !== undefined && { at_hash: halfHash(accessToken) }),
      sub: subject,
      amr,
      iss: issuer,
      ...(sessionClaims === undefined && { sid: sessionId }),
      acr,
      azp: clientId,
      scope: scopes.join(' '),
      exp: issuedAt + tokenLifetimeSeconds,
      iat: issuedAt,
      jti: randomUUID(),
      ...(nonce !== undefined && { nonce }),
      ...(authTime !== undefined && { auth_time: authTime }),
      aud: clientId,
      c_hash: halfHash(code),
      ...(includeNotBefore && { nbf: issuedAt }),
    };
    const message = `${encodeJson(header)}.${encodeJson(payload)}`;
    return `${message}.${sign('sha256', Buffer.from(message, 'ascii'), signingKey).toString('base64url')}`;
  }

  function verifiedIdTokenSubject(hint: string): string | undefined {
    const [protectedHeader, payload, signature, extra] = hint.split('.');
    if (!protectedHeader || !payload || !signature || extra !== undefined || protectedHeader !== encodeJson(header)) return;
    if (!verify('sha256', Buffer.from(`${protectedHeader}.${payload}`, 'ascii'), certificate.publicKey,
      Buffer.from(signature, 'base64url'))) return;
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
      // Staging accepts an expired signed hint for the subject of an active browser session.
      if (claims.iss === issuer && claims.aud === clientId && (claims.sid === undefined || typeof claims.sid === 'string') &&
          typeof claims.sub === 'string' && typeof claims.exp === 'number') return claims.sub;
    } catch {
      return undefined;
    }
  }

  return {
    discovery: () => Response.json(discoveryMetadata),
    jwks: () => Response.json(publicKeys),
    issueIdToken, verifiedIdTokenSubject,
  };
}
