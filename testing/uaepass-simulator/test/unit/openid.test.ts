import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, verify, X509Certificate, type JsonWebKey } from 'node:crypto';
import { test } from 'node:test';
import stagingMetadata from '../../fixtures/staging-openid-metadata.json' with { type: 'json' };
import { createOpenId, openidJwksPath } from '../../src/auth/openid.js';
import { personas } from '../../src/personas.js';
import { browserAcr, generalProfileScope } from '../../src/protocol/auth.js';

const clientId = 'synthetic-openid-test-client';
const identityOrigin = 'https://stg-ids.uaepass.ae';
const localOrigin = 'http://localhost:8789';
const issuedAt = 1_790_000_000;
const now = () => issuedAt * 1000;

test('OpenID discovery preserves staging metadata and rewrites localhost endpoints', async () => {
  const staging = createOpenId({ identityOrigin, clientId, now }).discovery();
  assert.equal(staging.status, 200);
  assert.equal(staging.headers.get('content-type'), 'application/json');
  const published = await staging.json() as typeof stagingMetadata;
  assert.deepEqual(published, stagingMetadata);
  assert.deepEqual(Object.keys(published), Object.keys(stagingMetadata));

  const local = createOpenId({ identityOrigin: localOrigin, clientId, now }).discovery();
  const metadata = await local.json() as typeof stagingMetadata;
  assert.equal(metadata.issuer, localOrigin + '/oauth2/token');
  assert.equal(metadata.jwks_uri, localOrigin + openidJwksPath);
  for (const value of Object.values(metadata)) {
    if (typeof value === 'string' && value.startsWith('http')) {
      assert.equal(new URL(value).origin, localOrigin);
    }
  }
});

test('an OpenID ID token has the observed claims and verifies against the synthetic certificate chain', async () => {
  const openid = createOpenId({ identityOrigin, clientId, now });
  const persona = personas.get('sop3');
  assert.ok(persona);
  const accessToken = 'synthetic-access-token';
  const code = 'synthetic-authorization-code';
  const scopes = ['openid', generalProfileScope];
  const nonce = 'synthetic-nonce';
  const sessionId = '00000000-0000-4000-8000-000000000000';

  const [encodedHeader, encodedPayload, encodedSignature] = openid.issueIdToken({
    accessToken, code, persona, scopes, nonce, sessionId, amr: ['synthetic-authenticator'],
  }).split('.');
  assert.ok(encodedHeader && encodedPayload && encodedSignature);
  const tokenHeader = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString()) as {
    x5t: string; kid: string; alg: string;
  };
  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString()) as Record<string, unknown>;
  const jwks = openid.jwks();
  assert.equal(jwks.status, 200);
  assert.equal(jwks.headers.get('content-type'), 'application/json');
  const { keys } = await jwks.json() as { keys: (JsonWebKey & { x5c: [string, string]; kid: string; 'x5t#S256': string })[] };
  assert.equal(keys.length, 1);
  const [key] = keys;
  assert.ok(key);
  assert.deepEqual(Object.keys(key), ['kty', 'x5t#S256', 'e', 'use', 'kid', 'x5c', 'alg', 'n']);
  assert.equal(key.x5c.length, 2);
  const [leafDer, caDer] = key.x5c;
  const leaf = new X509Certificate(Buffer.from(leafDer, 'base64'));
  const ca = new X509Certificate(Buffer.from(caDer, 'base64'));
  assert.match(leaf.subject, /Synthetic Signing/);
  assert.ok(ca.ca && leaf.verify(ca.publicKey));
  const { kty, n, e } = key;
  assert.deepEqual({ kty, n, e }, leaf.publicKey.export({ format: 'jwk' }));
  assert.ok(verify('sha256', Buffer.from(`${encodedHeader}.${encodedPayload}`), leaf.publicKey,
    Buffer.from(encodedSignature, 'base64url')));
  const fingerprint = createHash('sha256').update(leaf.raw).digest('hex');
  assert.deepEqual(tokenHeader, { x5t: key['x5t#S256'], kid: key.kid, alg: 'RS256' });
  assert.equal(Buffer.from(tokenHeader.x5t, 'base64url').toString('ascii'), fingerprint);
  assert.equal(Buffer.from(tokenHeader.kid, 'base64url').subarray(0, 64).toString('ascii'), fingerprint);
  assert.equal(tokenHeader.kid.length, 92);

  const halfHash = (value: string) => createHash('sha256').update(value).digest().subarray(0, 16).toString('base64url');
  assert.equal(payload.iss, stagingMetadata.issuer);
  assert.equal(payload.aud, clientId);
  assert.equal(payload.azp, clientId);
  assert.equal(payload.nonce, nonce);
  assert.equal(payload.sid, sessionId);
  assert.match(String(payload.isk), /^[a-f0-9]{64}$/);
  assert.equal(payload.sub, persona.profile.sub);
  assert.equal(payload.uuid, persona.profile.uuid);
  assert.equal(payload.idn, persona.profile.idn);
  assert.equal(payload.acr, browserAcr);
  assert.deepEqual(payload.amr, ['synthetic-authenticator']);
  assert.equal(payload.scope, scopes.join(' '));
  assert.equal(payload.iat, issuedAt);
  assert.equal(payload.nbf, issuedAt);
  assert.equal(payload.exp, issuedAt + 3600);
  assert.equal(payload.at_hash, halfHash(accessToken));
  assert.equal(payload.c_hash, halfHash(code));
});
