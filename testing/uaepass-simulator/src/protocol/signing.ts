// UAE PASS document signing wire values observed on staging. Simulator-only routes start with /_simulator.

// Signing API (stg-id)
export const tokenPath = '/trustedx-authserver/oauth/main-as/token';
export const signingPath = '/trustedx-resources/esignsp/v2';
export const processesPath = `${signingPath}/signer_processes`;
export const documentsPath = `${signingPath}/documents`;
export const signIdentitiesPath = `${signingPath}/sign_identities`;
export const validationPath = '/trustedx-gw/SoapGateway';

// Hosted review and consent pages
export const reviewPath = signingPath + '/ui';
export const reviewDocumentPath = reviewPath + '/documents/0';
export const gatewayPath = '/trustedx-authserver/oauth/main-as';
export const identityPath = '/trustedx-authserver/digitalid-idp/oauth/main-as';
export const authenticationPath = '/trustedx-authserver/digitalid-idp/authentication';
export const signingSamlPath = '/trustedx-authn-saml2/WSO2IDSQA';
export const signingSamlSsoPath = '/samlsso';
export const signingSamlReplyPath = '/trustedx-authn-saml2/authenticate';
export const signingLoaPath = '/trustedx-loa/authenticate';
export const flowPath = '/trustedx-authserver/digitalid-idp/oauth/authz/flow';
export const qualifiedConsentPath = '/trustedx-authserver/digitalid-idp/signatureConsent.xhtml';
export const advancedConsentPath = '/trustedx-authserver/digitalid-idp/mobileIdWaitForAuthn.xhtml';

// Simulator-only controls
export const advancedPhonePath = '/_simulator/signing-decision';

// URNs and error names
export const signingScope = 'urn:safelayer:eidas:sign:process:document';
export const signingProcess = 'urn:safelayer:eidas:processes:document:sign:esigp';
export const signaturePolicy = 'urn:safelayer:eidas:policies:sign:document:pdf';
export const reviewProfileScope = 'urn:safelayer:eidas:sign:identity:profile profile';
export const consentScope = 'urn:safelayer:eidas:sign:identity:use:server';
export const pendingResultError = 'SignerProcessResultNotAvailableException';

// Authentication challenges
export const clientChallenge = 'Basic realm="urn:safelayer:eidas:domain:oauth:client"';
export const signingChallenge = 'JWS realm=TrustedX, Bearer realm=TrustedX';
export const rejectedBearerChallenge = 'Bearer realm="TrustedX", error="invalid_token"';

// Qualified consent form
export const qualifiedForm = 'serverSignatureConsentForm';
export const authorizeButton = qualifiedForm + '-authorizeButton';
export const denyButton = qualifiedForm + '-denyButton';
export const hiddenPassword = qualifiedForm + '-hiddenCurrentPw';
export const visiblePassword = qualifiedForm + '-visibleCurrentPw';
export const simulatorSigningPassword = 'simulator-signing';

// Advanced consent form and its JSF polling request
export const waitingForm = 'waitForAuthnForm';
export const cancelButton = waitingForm + '-cancelButton';
export const pollButton = waitingForm + '-pollForAuthn-hidden';
export const viewStateField = 'javax.faces.ViewState';
export const pollFields = {
  'javax.faces.source': pollButton,
  'javax.faces.partial.event': 'click',
  'javax.faces.partial.execute': pollButton + ' ' + pollButton,
  'javax.faces.partial.render': pollButton,
  'javax.faces.behavior.event': 'action',
  'javax.faces.partial.ajax': 'true',
};

// Lifetimes
export const signingTokenLifetimeSeconds = 600;
export const phoneApprovalLifetimeMs = 5 * 60 * 1_000;
