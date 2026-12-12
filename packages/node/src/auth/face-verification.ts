import { createUaePassClient, UaePassError, type UaePassConfig } from './client.js';

export interface UaePassFaceVerificationClient {
  /** Exchange a face grant once and compare it with the signed-in user's server-held IDN. */
  verify(input: { code: string; expectedIdn: string }): Promise<void>;
}

function normalizeIdn(value: string): string | undefined {
  if (typeof value !== 'string' || !/^784(?:[0-9]{12}|-[0-9]{4}-[0-9]{7}-[0-9])$/.test(value)) {
    return undefined;
  }
  return value.replaceAll('-', '');
}

/** Requires a dedicated UAE PASS registration that enforces facial confirmation. */
export function createUaePassFaceVerificationClient(config: UaePassConfig): UaePassFaceVerificationClient {
  const client = createUaePassClient(config);
  if (config.clientId.trim().toLowerCase() === 'sandbox_stage') {
    throw new TypeError('Provide dedicated UAE PASS face verification credentials.');
  }
  return {
    async verify({ code, expectedIdn }) {
      const expected = normalizeIdn(expectedIdn);
      if (!expected) throw new TypeError('Provide a valid expected Emirates ID.');
      const { idn } = await client.getUserInfoFromCode(code);
      if (!idn) throw new UaePassError('missing_idn', 'userinfo');
      const actual = normalizeIdn(idn);
      if (!actual) throw new UaePassError('invalid_idn', 'userinfo');
      if (actual !== expected) throw new UaePassError('identity_mismatch', 'userinfo');
    },
  };
}
