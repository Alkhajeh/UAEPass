// Small Web Request/Response helpers shared by every simulated endpoint.
import { Buffer } from 'node:buffer';
import { MIMEType } from 'node:util';

/** A submitted form or a query string. */
export type Fields = FormData | URLSearchParams;

/** Returns the field's value only when it appears exactly once and is a non-empty string. */
export function singleValue(fields: Fields, name: string): string | undefined {
  const values = fields.getAll(name);
  return values.length === 1 && typeof values[0] === 'string' && values[0] ? values[0] : undefined;
}

export function hasRepeatedFields(fields: Fields): boolean {
  const names = new Set<string>();
  for (const name of fields.keys()) {
    if (names.has(name)) return true;
    names.add(name);
  }
  return false;
}

/** True when the form or query holds exactly the expected fields, each once with the expected value. */
export function sameForm(form: Fields, expected: Record<string, string>): boolean {
  return [...form].length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, value]) => form.getAll(key).length === 1 && form.get(key) === value);
}

/** Looks up an optional key, such as a form field that may be missing. */
export function lookup<V>(map: Map<string, V>, key: string | undefined): V | undefined {
  return key === undefined ? undefined : map.get(key);
}

export function mediaType(request: Request): string | undefined {
  return request.headers.get('Content-Type')?.split(';')[0];
}

export function declaredCharset(contentType: string | null) {
  const parameter = /;\s*charset\s*=\s*(?:"([^"]*)"|([^;]*))/i.exec(contentType ?? '');
  return parameter && (parameter[1] ?? parameter[2] ?? '').trim();
}

function charsetIsSupported(charset: string) {
  try {
    new TextDecoder(charset);
    return true;
  } catch {
    return false;
  }
}

export function charsetStatus(contentType: string | null) {
  const charset = declaredCharset(contentType);
  if (charset === null) return 'supported';
  if (!charset) return 'empty';
  return charsetIsSupported(charset) ? 'supported' : 'unsupported';
}

export function identityCharsetFailure(charset: Exclude<ReturnType<typeof charsetStatus>, 'supported'>) {
  if (charset === 'empty') return new Response(null, { status: 500 });
  return identityServerError();
}

export function identityServerError() {
  return new Response('<!doctype html><title>HTTP Status 500 – Internal Server Error</title>', {
    status: 500, headers: { 'Content-Type': 'text/html;charset=utf-8' },
  });
}

function readIdentityMediaRange(range: string) {
  const firstParameter = range.indexOf(';');
  const media = new MIMEType(firstParameter === -1 ? range : range.slice(0, firstParameter));
  if (firstParameter === -1) return media;

  const parameters = /;\s*([^=;\s]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;"]*)\s*(?=;|$)/gy;
  parameters.lastIndex = firstParameter;
  for (const [, name, raw] of range.matchAll(parameters)) {
    if (!name || raw === undefined) continue;
    const value = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw.trim();
    media.params.set(name.toLowerCase(), value);
  }
  return media;
}

export async function negotiateIdentityResponse(
  request: Request, contentType: string, respond: () => Response | Promise<Response>,
) {
  const accept = request.headers.get('Accept');
  if (accept === null) return respond();

  const representation = new MIMEType(contentType);
  const compatible = ['*/*', representation.type + '/*', representation.essence];
  let best: { media: MIMEType; quality: number; specificity: number } | undefined;
  // Staging separates ranges at commas even inside a quoted parameter.
  for (const range of accept.split(',')) {
    let media: MIMEType;
    try {
      media = readIdentityMediaRange(range);
    } catch {
      continue;
    }
    const specificity = compatible.indexOf(media.essence);
    if (specificity < 0) continue;
    const quality = Number(media.params.get('q') ?? 1);
    if (!best || quality > best.quality || (quality === best.quality && specificity > best.specificity)) {
      best = { media, quality, specificity };
    }
  }
  if (!best) return new Response(null, { status: 406 });

  const response = await respond();
  if (response.headers.get('Content-Type') === contentType) {
    const { media } = best;
    const attributes = [...media.params].sort(([left], [right]) => left < right ? -1 : Number(left > right));
    for (const [name, value] of attributes) {
      if (name !== 'q' && name !== 'charset') representation.params.set(name, value);
    }
    const charset = media.params.get('charset');
    if (charset !== null) {
      representation.params.set('charset', charsetIsSupported(charset) ? charset : 'UTF-8');
    }
    response.headers.set('Content-Type', representation.toString());
  }
  return response;
}

export function basicCredentials(clientId: string, clientSecret: string): string {
  return 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
}

export function cookieValue(request: Request, name: string): string | undefined {
  const prefix = `${name}=`;
  return request.headers.get('Cookie')?.split(';').map(pair => pair.trim())
    .find(pair => pair.startsWith(prefix))?.slice(prefix.length);
}

export function redirect(callback: string | URL, params: Record<string, string> = {}, cookie?: string, status = 303): Response {
  const url = new URL(callback);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const headers: Record<string, string> = { Location: url.href, 'Cache-Control': 'no-store' };
  if (cookie) headers['Set-Cookie'] = cookie;
  return new Response(null, { status, headers });
}

/** A 302 redirect, which the staging identity hosts use between their own pages. */
export function found(target: string | URL, params?: Record<string, string>, cookie?: string): Response {
  return redirect(target, params, cookie, 302);
}

export function jsonError(status: number, error: string, description?: string): Response {
  return Response.json({ error, ...(description && { error_description: description }) }, { status });
}

export function providerAccessDenied(): Response {
  return new Response('<!doctype html><html><head><title>Access Denied</title></head><body>Access Denied</body></html>', {
    status: 403, headers: { 'Content-Type': 'text/html' },
  });
}

export function gatewayAccessForbidden(): Response {
  return new Response('<!doctype html><title>Access Forbidden</title><h1>Access Forbidden</h1>', {
    status: 403, headers: { 'Content-Type': 'text/html', Pragma: 'no-cache' },
  });
}

export function allow(methods: string): Response {
  return new Response(null, { status: 405, headers: { Allow: methods } });
}
