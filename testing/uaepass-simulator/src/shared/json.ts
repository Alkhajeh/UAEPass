/**
 * Reads a property from untrusted JSON, like `value?.[key]`, and returns it as `unknown`
 * so each caller checks what it found.
 */
export function prop(value: unknown, key: string): unknown {
  if (value === null || value === undefined) return undefined;
  return Reflect.get(Object(value), key);
}
