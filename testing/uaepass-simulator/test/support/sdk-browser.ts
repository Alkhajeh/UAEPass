import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { FaceRegistration } from '../../src/index.js';
import { browserSignInFields, hiddenInputs, readBrowserWaiting, submitBrowserDecision } from './browser-auth.js';

function location(response: Response) {
  assert.equal(response.status, 302);
  return new URL(response.headers.get('location')!);
}

// Drive only the simulated browser. Each backend SDK performs its own HTTP exchange.
export function localBrowser(origin: string) {
  const cookies = new Map<string, string>();

  async function send(path: string | URL, fields?: Record<string, string>) {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    const headers = new Headers();
    if (cookies.size > 0) headers.set('Cookie', [...cookies.values()].join('; '));
    if (fields) headers.set('Origin', origin);
    const response = await fetch(url, {
      method: fields ? 'POST' : 'GET',
      headers,
      ...(fields && { body: new URLSearchParams(fields) }),
      redirect: 'manual',
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0] ?? '';
      const name = pair.split('=', 1)[0] ?? '';
      if (/; Max-Age=0\b/i.test(cookie)) cookies.delete(name);
      else cookies.set(name, pair);
    }
    return response;
  }

  function authorize(client: FaceRegistration, state: string, username?: string) {
    const url = new URL('/idshub/authorize', origin);
    url.search = new URLSearchParams({
      client_id: client.clientId, redirect_uri: client.redirectUri, state, response_type: 'code',
      scope: 'urn:uae:digitalid:profile:general', acr_values: 'urn:safelayer:tws:policies:authentication:level:low',
      ...(username && { username }),
    }).toString();
    return url;
  }

  function readCode(callback: URL, client: FaceRegistration, state: string) {
    assert.ok(callback.searchParams.get('state') === state);
    assert.equal(callback.origin + callback.pathname, client.redirectUri);
    const code = callback.searchParams.get('code');
    assert.ok(code);
    return code;
  }

  async function signIn(client: FaceRegistration, persona: string) {
    const state = randomUUID();
    const start = authorize(client, state);
    const login = location(await send(location(await send(start))));
    const form = browserSignInFields(await (await send(login)).text(), persona);
    const waiting = location(await send('/commonauth', form));
    const routes = readBrowserWaiting(await (await send(waiting)).text(), waiting);
    const resumed = await submitBrowserDecision(send, routes, 'approve');
    const callback = location(await send(location(resumed)));
    return readCode(callback, client, state);
  }

  async function approveFace(client: FaceRegistration, idn: string) {
    const state = randomUUID();
    const start = authorize(client, state, idn);
    const phone = await send(location(await send(start)));
    assert.equal(phone.status, 200);
    const form = hiddenInputs(await phone.text());
    const callback = location(await send('/_simulator/face-verification', { ...form, decision: 'approve' }));
    return readCode(callback, client, state);
  }

  return { cookies, send, signIn, approveFace };
}
