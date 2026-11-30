// SOAP gateway values for PDF signature update and verification.

export const xmlnsSoap = 'http://schemas.xmlsoap.org/soap/envelope/';
export const xmlnsDss = 'http://www.docs.oasis-open.org/dss/2004/06/oasis-dss-1.0-core-schema-wd-27.xsd';
export const xmlnsTrustedX = 'http://www.safelayer.com/TWS';
export const xmlnsWsse = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd';
export const soapPasswordType = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText';
export const signerIdentityFormat = 'urn:oasis:names:tc:SAML:1.1:nameid-format:X509SubjectName';
export const resultPrefix = 'urn:oasis:names:tc:dss:1.0:';
export const validSignature = 'ValidSignature_OnAllDocuments';
export const verifyingPolicy = 'urn:uae:tws:verification:policy:digitalid';
export const validationPolicy = 'urn:uae:tws:validation:policy:digitalid';
export const updateSignatureType = 'urn:oasis:names:tc:dss:1.0:profiles:XAdES:forms:ES-A';
export const authPolicy = 'urn:safelayer:tws:policies:authentication:oauth:clients';
export const actionProfiles = {
  Update: 'urn:safelayer:tws:dss:1.0:profiles:nonrep:1.0',
  Verify: 'urn:safelayer:tws:dss:1.0:profiles:pdf:1.0:verify',
} as const;
export type SoapAction = keyof typeof actionProfiles;

export function isSoapAction(value: string): value is SoapAction {
  return Object.hasOwn(actionProfiles, value);
}
export const responseProfiles = { ...actionProfiles, Update: 'urn:safelayer:tws:dss:1.0:profiles:nonrep:1.1' } as const;
