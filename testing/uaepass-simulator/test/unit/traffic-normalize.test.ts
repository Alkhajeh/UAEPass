import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { normalizeRecordings } from '../../tools/traffic/normalize.js';

test('traffic normalization keeps shared values, stable token claims, and repeated header order', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'uaepass-normalize-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const recording = join(directory, 'traffic.jsonl');
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const tokenHeader = encode({ alg: 'RS256', kid: 'test-key', x5t: 'test-thumbprint' });

  function record(seed: string, { splitState = false, nonce = 'client-nonce', reverseHeaders = false } = {}) {
    const state = `${seed.repeat(64)}.${seed.repeat(22)}`;
    const jti = `00000000-0000-4000-8000-${seed.repeat(12)}`;
    const token = `${tokenHeader}.${encode({ iss: 'https://stg-ids.uaepass.ae', jti, nonce,
      iat: 1000, exp: 4600, at_hash: seed.repeat(22) })}.${seed.repeat(64)}`;
    const cookies = ['first=one', 'second=two'];
    const viewState = seed === 'a' ? '-30:40' : '-45:60';
    const exchanges = [
      {
        instance: 1, request: { method: 'GET', url: 'http://localhost:9000/start', headers: [], body: '' },
        response: { status: 200, headers: (reverseHeaders ? [...cookies].reverse() : cookies).map(value => ['set-cookie', value]),
          cookies, body: `<input name="javax.faces.ViewState" value="${viewState}"><input name="session_state" value="${state}">${JSON.stringify({ id_token: token })}` },
      },
      {
        instance: 1, request: { method: 'POST', url: 'http://localhost:9000/finish', headers: [],
          body: new URLSearchParams({ 'javax.faces.ViewState': viewState, id_token_hint: token,
            session_state: splitState ? `${seed.repeat(64)}.${'z'.repeat(22)}` : state }).toString() },
        response: { status: 200, headers: [], cookies: [], body: '' },
      },
    ];
    writeFileSync(recording, exchanges.map(value => JSON.stringify(value)).join('\n'));
    return normalizeRecordings(directory).text;
  }

  const baseline = record('a');
  assert.equal(baseline, record('b'));
  assert.notEqual(baseline, record('b', { splitState: true }));
  assert.notEqual(baseline, record('b', { nonce: 'different-client-nonce' }));
  assert.notEqual(baseline, record('b', { reverseHeaders: true }));
});
