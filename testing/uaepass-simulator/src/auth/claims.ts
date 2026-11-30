import { identityBlankValue } from '../protocol/auth.js';

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The identity server also reads object literals with single quotes, bare keys, or trailing commas.
// Normalize those tokens and let JSON.parse validate the result.
function parseIdentityObject(input: string): unknown {
  const source = input.replace(/^[\x00-\x20]+/, '');
  if (!source.startsWith('{')) return undefined;
  const tokens = /[\x00-\x20]+|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[{}\[\],:]|[^\x00-\x20{}\[\],:'"\\]+/gy;
  const parts: string[] = [];
  let depth = 0;
  for (const [token] of source.matchAll(tokens)) {
    if (/^[\x00-\x20]/.test(token)) continue;
    if (token === '{' || token === '[') {
      depth++;
    } else if (token === '}' || token === ']') {
      if (parts.at(-1) === ',') parts.pop();
      parts.push(token);
      if (--depth === 0) return parseJson(parts.join(''));
      continue;
    }
    if (token.startsWith("'")) {
      const inner = token.slice(1, -1).replace(/\\([\s\S])|"/g,
        (match, escape) => escape === "'" ? "'" : match === '"' ? '\\"' : match);
      parts.push('"' + inner + '"');
    } else if (/^[A-Za-z_$]/.test(token) && !['true', 'false', 'null'].includes(token)) {
      parts.push(JSON.stringify(token));
    } else {
      parts.push(token);
    }
  }
  return undefined;
}

function readIdentityObject(source: string) {
  const strictValue = parseJson(source);
  const parsed = strictValue === undefined ? parseIdentityObject(source) : strictValue;
  return isObject(parsed) ? parsed : undefined;
}

export function readOpenIdClaims(input: string | undefined, hasMaxAge: boolean) {
  const ignored = { invalidClaims: false, authTimeRequested: false };
  const invalid = { ...ignored, invalidClaims: true };
  // A nonzero age supplies auth_time without reading the current request's essential claims.
  if (hasMaxAge || input === undefined || identityBlankValue.test(input)) return ignored;

  const claims = readIdentityObject(input);
  if (!claims) return invalid;
  if (!Object.hasOwn(claims, 'id_token')) return ignored;
  const section = claims.id_token;
  if (!isObject(section)) return invalid;

  let authTimeRequested = false;
  for (const [name, value] of Object.entries(section)) {
    if (value === null) continue;
    const definition = typeof value === 'string' ? readIdentityObject(value) : value;
    if (!isObject(definition)) return invalid;
    if (name === 'auth_time') {
      authTimeRequested = definition.essential === true ||
        (typeof definition.essential === 'string' && definition.essential.toLowerCase() === 'true');
    }
  }
  return { ...ignored, authTimeRequested };
}
