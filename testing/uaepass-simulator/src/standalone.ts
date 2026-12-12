import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  type AuthRegistration, type FaceRegistration, createUaePassSimulator, type SigningRegistration, type SimulatorRequest, type UaePassSimulator,
} from './index.js';
import type { QualifiedApprovalOutcome } from './types.js';
import { authCallback, createPlayground, faceCallback, playgroundPath, signingCallback } from './playground/playground.js';
import { handlesRegisteredAppOrigin } from './auth/index.js';
import defaultRegistration from '../registration.example.json' with { type: 'json' };

// Serves the simulator and playground on a loopback HTTP port.

export const defaultPort = 8789;
const maxBodyBytes = 32 * 1024 * 1024;

async function readBody(request: IncomingMessage): Promise<Buffer | undefined | null> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  if (Number(request.headers['content-length']) > maxBodyBytes) {
    request.resume();
    return null;
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export interface Registration {
  auth: AuthRegistration;
  faceVerification?: FaceRegistration;
  signing: SigningRegistration;
}

export interface StandaloneOptions {
  port?: number | undefined;
  /** One optional app registration. The playground shares its credentials. */
  registration?: Registration | undefined;
  /** Checked by the simulator, so a command-line value can be passed through. */
  qualifiedApprovalOutcome?: string | undefined;
  /** Collect request summaries for HTTP tests. */
  recordRequests?: boolean;
}

export interface StandaloneServer {
  origin: string;
  close(): Promise<void>;
  requests: SimulatorRequest[];
}

function validateRegistration(registration: Partial<Registration> | undefined) {
  const { auth, signing } = registration ?? {};
  const fields = [
    auth?.clientId, auth?.clientSecret, auth?.redirectUri, auth?.logoutRedirectUri,
    signing?.clientId, signing?.clientSecret, signing?.finishCallbackUrl,
  ];
  if (fields.some((value) => typeof value !== 'string' || !value.trim())) {
    throw new TypeError('Provide the authentication and signing clients and their registered callback URLs.');
  }
}

export async function startStandalone(
  { port = defaultPort, registration, qualifiedApprovalOutcome, recordRequests = false }: StandaloneOptions = {},
): Promise<StandaloneServer> {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Choose a valid port.');
  if (registration !== undefined) validateRegistration(registration);
  const appRegistration = registration ?? defaultRegistration;
  const requests: SimulatorRequest[] = [];
  const registeredAppOrigins = new Set(
    [appRegistration.auth.redirectUri, appRegistration.auth.logoutRedirectUri].map(callback => new URL(callback).origin),
  );

  if (appRegistration.faceVerification) {
    registeredAppOrigins.add(new URL(appRegistration.faceVerification.redirectUri).origin);
  }

  // Set once the server is listening and its port is known.
  let origin!: string;
  let simulator!: UaePassSimulator;
  let playground: ReturnType<typeof createPlayground> | undefined;
  const server = createServer(async (incoming, outgoing) => {
    try {
      // Node always sets the URL and method on a request the server receives.
      const url = new URL(incoming.url ?? '/', origin);
      const source = incoming.headers.origin;
      const registeredAppRequest = source && registeredAppOrigins.has(source) && handlesRegisteredAppOrigin(url.pathname);
      if (incoming.headers.host !== url.host || url.origin !== origin ||
          (source && source !== origin && !registeredAppRequest)) {
        incoming.resume();
        return outgoing.writeHead(403).end();
      }
      // The Web Request constructor rejects TRACE before the provider can route it.
      if (incoming.method === 'TRACE') {
        incoming.resume();
        return outgoing.writeHead(405).end();
      }
      const body = await readBody(incoming);
      if (body === null) return outgoing.writeHead(413).end();

      const headers = new Headers();
      for (let index = 0; index + 1 < incoming.rawHeaders.length; index += 2) {
        headers.append(incoming.rawHeaders[index] ?? '', incoming.rawHeaders[index + 1] ?? '');
      }
      const request = new Request(url, { method: incoming.method ?? 'GET', headers, body: body ?? null });
      const response = await playground?.(request, url) ?? await simulator.handle(request);
      const bytes = response.body ? Buffer.from(await response.arrayBuffer()) : undefined;
      const responseHeaders: Record<string, string | string[]> = Object.fromEntries(response.headers);
      // Keep the Origin header on same-origin browser form submissions.
      responseHeaders['referrer-policy'] = 'same-origin';
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) responseHeaders['set-cookie'] = cookies;
      return outgoing.writeHead(response.status, responseHeaders).end(bytes);
    } catch {
      return outgoing.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end('The local simulator could not complete the request.');
    }
  });

  let closing;
  function close() {
    closing ??= new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    return closing;
  }

  const listening = once(server, 'listening');
  server.listen(port, '127.0.0.1');
  await listening;
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const auth: AuthRegistration = {
    ...appRegistration.auth,
    redirectUri: origin + authCallback,
    logoutRedirectUri: origin + playgroundPath,
  };
  const face = appRegistration.faceVerification && { ...appRegistration.faceVerification, redirectUri: origin + faceCallback };
  const signing: SigningRegistration = {
    ...appRegistration.signing,
    finishCallbackUrl: origin + signingCallback,
  };
  try {
    simulator = createUaePassSimulator({
      origin,
      ...appRegistration,
      additionalCallbacks: {
        ...(face && { faceVerification: [face.redirectUri] }),
        signIn: [auth.redirectUri], logout: [auth.logoutRedirectUri], signing: [signing.finishCallbackUrl],
      },
      ...(recordRequests && { onRequest: (request: SimulatorRequest) => requests.push(request) }),
      ...(qualifiedApprovalOutcome !== undefined && { qualifiedApprovalOutcome: qualifiedApprovalOutcome as QualifiedApprovalOutcome }),
    });
    playground = createPlayground({ origin, auth, face, signing, simulator, appCallbacks: appRegistration });
  } catch (error) {
    await close();
    throw error;
  }

  return { origin, close, requests };
}
