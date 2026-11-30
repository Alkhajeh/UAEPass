import { allow } from './http.js';

export interface Route<H> {
  handler: H;
  /** A pattern's capture groups. An optional group that did not match is undefined at run time. */
  params: string[];
}

/**
 * Builds a lookup from route keys to handlers. Exact keys win over patterns, and
 * patterns are tried in order. A pattern's capture groups are returned as params.
 */
export function createRouter<H>(routes: [string | RegExp, H][]): (key: string) => Route<H> | undefined {
  const exact = new Map<string, H>();
  const patterns: [RegExp, H][] = [];
  for (const [key, handler] of routes) {
    if (key instanceof RegExp) patterns.push([key, handler]);
    else exact.set(key, handler);
  }
  return (key) => {
    const handler = exact.get(key);
    if (handler) return { handler, params: [] };
    for (const [pattern, patternHandler] of patterns) {
      const match = pattern.exec(key);
      if (match) return { handler: patternHandler, params: match.slice(1) };
    }
    return undefined;
  };
}

/**
 * Wraps a handler so that any other method gets the provider's 405 with an Allow header,
 * before the handler runs.
 */
export function methods<Rest extends unknown[]>(
  allowed: readonly string[],
  handler: (request: Request, ...rest: Rest) => Response | Promise<Response>,
): (request: Request, ...rest: Rest) => Response | Promise<Response> {
  const header = allowed.join(', ');
  return (request, ...rest) => allowed.includes(request.method) ? handler(request, ...rest) : allow(header);
}
