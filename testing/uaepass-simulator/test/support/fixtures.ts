import assert from 'node:assert/strict';
import personasJson from '../../fixtures/personas.json' with { type: 'json' };
import soapJson from '../../fixtures/staging-soap-shapes.json' with { type: 'json' };
import stagingJson from '../../fixtures/staging-wire-shapes.json' with { type: 'json' };

/** Recorded staging request and response shapes. */
export const staging = stagingJson;
/** Recorded SOAP envelope shapes. */
export const soapShapes = soapJson;
/** Synthetic personas, keyed by account. */
export const personas = personasJson;

/** The parts of a recorded request that assertRequest compares. */
export interface RequestContract {
  path: string;
  method: string;
  queryFields?: readonly string[];
  authorizationScheme?: string;
  contentType?: string;
  cacheControl?: string;
}

/** The parts of a recorded response that assertResponse compares. `body` is a wire shape. */
export interface ResponseContract {
  status: number;
  headers: Readonly<Record<string, string | null>>;
  body?: unknown;
}

/** The parts of a recorded redirect that redirectTo compares. */
export interface RedirectContract {
  status: number;
  path?: string;
  queryFields?: readonly string[];
}

/** Reads a fixture list item, and fails clearly when it is missing. */
export function item<T>(list: readonly T[], index: number): T {
  const value = list[index];
  assert.ok(value !== undefined, `The fixture has no item ${index}.`);
  return value;
}

/** Reads a fixture entry by a key the test computed, and fails clearly when it is missing. */
export function entry<T>(record: Readonly<Record<string, T>>, key: string): T {
  const value = record[key];
  assert.ok(value !== undefined, `The fixture has no entry for ${key}.`);
  return value;
}
