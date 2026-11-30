import { Buffer } from 'node:buffer';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Turns recorded exchanges into text that is stable across runs: generated IDs become
// numbered placeholders per simulator instance, and dates, ports, and byte offsets are masked.

interface Recorded {
  instance: number;
  request: { method: string; url: string; headers: [string, string][]; body: string };
  response: { status: number; headers: [string, string][]; cookies: string[]; body: string };
}

const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const hex32 = /(?<=[?&;=\s"'/]|%2F|^)[0-9a-f]{32}(?=[&"';\s<]|$)/g;
const signingId = /(?<![0-9a-zA-Z])[0-9a-v]{26}(?:[0-9a-v]{6})?(?![0-9a-zA-Z])/g;
const shortInteraction = /(iid=|"iid" value=")([0-9a-f]{9})\b/g;
const sessionState = /(\bsession_state(?:=|%3D)|"session_state"\s*:\s*"|"session_state" value=")([0-9a-f]{64}\.[A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/gi;
const viewState = /(javax\.faces\.ViewState=|"javax\.faces\.ViewState" value=")(-?\d+(?::|%3A)-?\d+)/gi;
const jwt = /(?<![A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]*)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)(?![A-Za-z0-9_-])/g;
const derivedClaims = ['isk', 'at_hash', 'c_hash'];
const date = /(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d\d \w{3} \d{4} \d\d:\d\d:\d\d GMT|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g;
const port = /localhost(:|%3A|%253A)\d+/gi;
const boundary = /-{2,}[-\w]*?(formdata-undici|WebKitFormBoundary)[-\w]*/g;
const ignoredHeaders = new Set(['content-length', 'date']);

function normalizeText(text: string, rename: (kind: string) => (value: string) => string): string {
  const decoded = (data: string) => normalizeText(Buffer.from(data.replace(/\s+/g, ''), 'base64').toString('latin1'), rename);
  return text
    .replace(jwt, (value, header: string, payload: string, signature: string) => {
      try {
        const { alg, kid, x5t } = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
        if (alg !== 'RS256' || typeof kid !== 'string' || typeof x5t !== 'string') return value;
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
        if (typeof claims.jti !== 'string' || typeof claims.iss !== 'string') return value;
        for (const name of derivedClaims) {
          if (typeof claims[name] === 'string') claims[name] = rename(name)(claims[name]);
        }
        return `JWT[${header},${JSON.stringify(claims)},${rename('signature')(signature)}:${signature.length}]`;
      } catch {
        return value;
      }
    })
    .replace(/(Base64Data[^>]*>)([A-Za-z0-9+/=\s]{40,})(<)/g, (_, open: string, data: string, close: string) =>
      `${open}B64[${decoded(data)}]${close}`)
    .replace(/("|>|^)([A-Za-z0-9+/]{100,}={0,2})("|<|$)/g, (_, open: string, data: string, close: string) =>
      `${open}B64[${decoded(data)}]${close}`)
    .replace(uuid, rename('id'))
    .replace(hex32, rename('hex'))
    .replace(signingId, rename('sid'))
    .replace(shortInteraction, (_, prefix: string, value: string) => prefix + rename('iid')(value))
    .replace(sessionState, (_, prefix: string, value: string) => prefix + rename('sessionState')(value))
    .replace(viewState, (_, prefix: string, value: string) => prefix + rename('viewState')(value.replace(/%3a/i, ':')))
    .replace(date, '<date>')
    .replace(port, 'localhost:<port>')
    .replace(boundary, '<boundary>')
    .replace(/data-timeout="(\d+)/g, (match, milliseconds: string) =>
      match.replace(milliseconds, `${Math.round(Number(milliseconds) / 1000)}s`))
    .replace(/Length \d+/g, 'Length <n>')
    .replace(/(?<=startxref\n)\d+|(?<=\n)\d{10} 00000 n/g, '<off>');
}

/** Reads every recording in a directory and returns one normalized block per simulator instance, sorted. */
export function normalizeRecordings(directory: string): { text: string; instances: number; exchanges: number } {
  const blocks: string[] = [];
  let exchanges = 0;
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.jsonl'))) {
    const byInstance = new Map<number, Recorded[]>();
    for (const line of readFileSync(join(directory, file), 'utf8').split('\n').filter(Boolean)) {
      const record = JSON.parse(line) as Recorded;
      const list = byInstance.get(record.instance) ?? [];
      list.push(record);
      byInstance.set(record.instance, list);
    }
    for (const records of byInstance.values()) {
      const names = new Map<string, string>();
      const rename = (kind: string) => (value: string) => {
        if (!names.has(value)) names.set(value, `<${kind}${names.size}>`);
        return names.get(value) ?? value;
      };
      exchanges += records.length;
      blocks.push(records.map(({ instance: _, ...record }) => JSON.stringify(record, (key, value: unknown) => {
        if (key === 'headers' && Array.isArray(value)) {
          // Sort by header name only so repeated values keep their order.
          return (value as [string, string][]).filter(([name]) => !ignoredHeaders.has(name.toLowerCase()))
            .sort(([left], [right]) => left < right ? -1 : Number(left > right));
        }
        return typeof value === 'string' ? normalizeText(value, rename) : value;
      })).join('\n'));
    }
  }
  blocks.sort();
  return { text: blocks.join('\n\n====\n\n'), instances: blocks.length, exchanges };
}
