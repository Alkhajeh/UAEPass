import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { auth, uuid } from './contract.js';

export const generalProfileScope = 'urn:uae:digitalid:profile:general';

export function location(response: Response) {
  assert.equal(response.status, 302);
  const target = response.headers.get('Location');
  assert.ok(target);
  return new URL(target);
}

export const halfHash = (value: string) => createHash('sha256').update(value).digest().subarray(0, 16).toString('base64url');
export const sessionStatePattern = /^[0-9a-f]{64}\.[A-Za-z0-9_-]{22}$/;

export function sessionStateSalt(value: string | null, browserState: string) {
  assert.ok(value);
  assert.match(value, sessionStatePattern);
  const [hash, salt] = value.split('.');
  const expected = createHash('sha256')
    .update([auth.clientId, new URL(auth.redirectUri).origin, browserState, salt].join(' ')).digest('hex');
  assert.equal(hash, expected);
  return salt;
}

export function browserStateFrom(response: Response) {
  const opbs = response.headers.getSetCookie().find(value => value.startsWith('opbs='))?.split(';')[0];
  assert.ok(opbs);
  const browserState = opbs.slice('opbs='.length);
  assert.match(browserState, uuid);
  return browserState;
}
