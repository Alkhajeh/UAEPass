import fixtures from '../fixtures/personas.json' with { type: 'json' };
import type { Persona, SigningLevel } from './types.js';

// Synthetic test accounts and the signing levels each one can use.
const signingLevels = new Map<string, SigningLevel[]>([
  ['sop2', ['advanced']],
  ['sop3', ['qualified', 'advanced']],
]);

export const personas = new Map<string, Persona>(Object.entries(fixtures).map(([key, data]) => [
  key, { ...data, signingLevels: signingLevels.get(key) ?? [] },
]));

export function profileForScopes({ profile, scopedClaims }: Persona, scopes: readonly string[]) {
  const claims = { ...profile };
  for (const scope of scopes) {
    if (scopedClaims && Object.hasOwn(scopedClaims, scope)) Object.assign(claims, scopedClaims[scope]);
  }
  return claims;
}
