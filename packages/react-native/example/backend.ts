import 'react-native-get-random-values';

export type Locale = 'en' | 'ar';
export type Level = 'qualified' | 'advanced';
export type Status = 'pending' | 'processing' | 'signed' | 'canceled' | 'failed';
export type Transaction = Readonly<{ id: string; token: string; level: Level; locale: Locale }>;

const origin = 'http://127.0.0.1:8787';
const statuses = new Set(['pending', 'processing', 'signed', 'canceled', 'failed']);
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function nonce(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => alphabet[byte & 63]).join(
    '',
  );
}

export function newTransaction(level: Level, locale: Locale): Transaction {
  return { id: nonce(), token: nonce(), level, locale };
}

export class BackendError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super('The local backend request failed');
  }
}

async function request(
  path: string,
  method: string,
  signal: AbortSignal,
  token?: string,
  code?: string,
) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (code) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(origin + path, {
      method,
      headers,
      signal,
      body: code ? JSON.stringify({ code }) : undefined,
    });
  } catch {
    throw new BackendError('connection');
  }
  if (response.status !== 200) {
    const problem = await response.json().catch(() => null);
    throw new BackendError(
      typeof problem?.error === 'string' ? problem.error : 'unavailable',
      response.status,
    );
  }
  return response;
}

export async function exchange(code: string, signal: AbortSignal) {
  const result = await request('/auth/uaepass', 'POST', signal, undefined, code);
  if ((await result.json()).ok !== true) throw new BackendError('unavailable');
}

const pathOf = (tx: Transaction) => '/signing/app/transactions/' + tx.id;

function readStatus(data: Record<string, unknown>, tx: Transaction): Status {
  if (
    data.signatureLevel !== tx.level ||
    typeof data.status !== 'string' ||
    !statuses.has(data.status)
  )
    throw new BackendError('unavailable');
  return data.status as Status;
}

export async function openTransaction(tx: Transaction, signal: AbortSignal, code?: string) {
  const query = '?level=' + tx.level + '&locale=' + tx.locale;
  const response = await request(pathOf(tx) + query, 'PUT', signal, tx.token, code);
  const data = await response.json();
  if (data.transactionId !== tx.id) throw new BackendError('unavailable');
  const status = readStatus(data, tx);
  if (status !== 'pending') return { status };
  if (typeof data.approvalUri !== 'string' || typeof data.finishCallbackUri !== 'string')
    throw new BackendError('unavailable');
  return {
    status,
    approval: { approvalUri: data.approvalUri, finishCallbackUri: data.finishCallbackUri },
  };
}

export async function checkTransaction(tx: Transaction, signal: AbortSignal): Promise<Status> {
  const response = await request(pathOf(tx) + '/check', 'POST', signal, tx.token);
  return readStatus(await response.json(), tx);
}

export async function verifiedPdf(tx: Transaction, signal: AbortSignal): Promise<Uint8Array> {
  const response = await request(pathOf(tx) + '/pdf', 'GET', signal, tx.token);
  if (
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/pdf'
  )
    throw new BackendError('unavailable');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') throw new BackendError('unavailable');
  return bytes;
}
