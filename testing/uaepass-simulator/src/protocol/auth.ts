// UAE PASS authentication wire values observed on staging: paths, URNs, form
// fields, cookies, and lifetimes. Simulator-only routes start with /_simulator.

// Provider API host (stg-id)
export const authorizationPath = '/idshub/authorize';
export const exchangePath = '/idshub/token';
export const introspectionPath = '/idshub/introspect';
export const userInfoPath = '/idshub/userinfo';
export const logoutPath = '/idshub/logout';
export const identityLogoutPath = '/trustedx-authserver/digitalid-idp/logout';
export const loggedOutPath = '/trustedx-authserver/digitalid-idp/loggedOut.xhtml';

// Identity host (stg-ids)
export const oauthAuthorizationPath = '/oauth2/authorize';
export const oauthTokenPath = '/oauth2/token';
export const oauthUserInfoPath = '/oauth2/userinfo';
export const oauthIntrospectionPath = '/oauth2/introspect';
export const deniedDeviceAuthorizationPath = '/oauth2/null';
export const oidcLogoutPath = '/oidc/logout';
export const oidcLogoutPagePath = '/authenticationendpoint/oauth2_logout.do';
export const commonAuthPath = '/commonauth';
export const loginPath = '/authenticationendpoint/login.do';
export const approvalPath = '/authenticationendpoint/polling.jsp';
export const mobileWaitingPath = '/authenticationendpoint/mobileWaiting.jsp';
export const retryPath = '/authenticationendpoint/retry.do';
export const signingLoginErrorPath = '/authenticationendpoint/error.jsp';
export const signingLoginCancelStatus = 'Unauthorized';
export const signingLoginCancelMessage = 'You have to log out from the professional user portal first before login to this.';
export const missingAuthContextFields = { status: 'authentication.context.null', statusMsg: 'authentication.context.null.description' };
export const oauthErrorPath = '/authenticationendpoint/oauth2_error.do';
export const oauthConsentPath = '/authenticationendpoint/oauth2_authz.do';
export const oidcConsentPath = '/authenticationendpoint/oauth2_consent.do';
export const loginContextPath = '/logincontext';
export const transactionStatusPath = '/auth/trx/status';

// Simulator-only controls
export const faceDecisionPath = '/_simulator/face-verification';
export const browserPhonePath = '/_simulator/browser-approval';
export const nativeDecisionPath = '/_simulator/native-approval';

// Authentication levels and scopes
export const mobileOnDevice = 'urn:digitalid:authentication:flow:mobileondevice';
export const browserAcr = 'urn:safelayer:tws:policies:authentication:level:low';
export const generalProfileScope = 'urn:uae:digitalid:profile:general';
export const profileTypeScope = `${generalProfileScope}:profileType`;
export const unifiedIdScope = `${generalProfileScope}:unifiedId`;
export const pkceValue = /^[A-Za-z0-9._~-]{43,128}$/;
// Java's whitespace check excludes nonbreaking spaces.
export const identityBlankValue = /^[\u0009-\u000D\u001C-\u0020\u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]*$/;
export const additionalResponseTypes = ['none', 'device', 'id_token', 'token', 'id_token token', 'code id_token', 'code token', 'code id_token token'] as const;
export const unauthorizedGrantDescription = 'The authenticated client is not authorized to use this authorization grant type';
export type AuthorizationResponseType = 'code' | (typeof additionalResponseTypes)[number];

export function isAuthorizationResponseType(value: string | undefined): value is AuthorizationResponseType {
  return value === 'code' || additionalResponseTypes.some((type) => type === value);
}

/** The staging gateway and hybrid response fragment iterate Java hash buckets in this order. */
export function stagingMapKeys(source: Iterable<string>) {
  const keys = [...new Set(source)];
  let capacity = 16;
  while (keys.length > capacity * 0.75) capacity *= 2;
  function bucket(name: string) {
    let hash = 0;
    for (let index = 0; index < name.length; index += 1) hash = (31 * hash + name.charCodeAt(index)) | 0;
    return (hash ^ (hash >>> 16)) & (capacity - 1);
  }
  return keys.sort((left, right) => bucket(left) - bucket(right));
}

/** The gateway preserves the first value for each parameter before ordering the keys. */
export function gatewayQuery(source: URLSearchParams) {
  const unique = new Map<string, string>();
  for (const [name, value] of source) {
    if (!unique.has(name)) unique.set(name, value);
  }
  const query = new URLSearchParams();
  for (const name of stagingMapKeys(unique.keys())) query.set(name, unique.get(name)!);
  return query;
}

// Authorization errors, keyed by the message staging shows
export const invalidLogoutHint = 'Error occurred while extracting data from id token.';
export const repeatedAuthorizationParameters = 'Invalid authorization request with repeated parameters';
export const oauthErrors = {
  'Invalid authorization request': 'invalid_request',
  'Session Timed Out': 'access_denied',
  'Client Id is not present in the authorization request': 'invalid_request',
  'application.not.found': 'invalid_client',
  'invalid.redirect.uri': 'invalid_request',
  'callback.not.match': 'invalid_callback',
  [repeatedAuthorizationParameters]: 'invalid_request',
  [invalidLogoutHint]: 'access_denied',
} as const;
export type OAuthErrorMessage = keyof typeof oauthErrors;

export const sandboxApplication = 'UAE PASS Staging Sandbox';
export const providerTenant = 'carbon.super';
export const tokenClientChallenge = 'Basic realm=stg-ids.uaepass.ae';

// Browser sign-in forms
export const loginButton = 'basicPasswordForm-submitButton';
export const rememberMeField = 'rememberme';
export const rememberMeValue = '1';
export const simulatedLoginMarker = 'simulated-login';
export const unregisteredAccount = 'unregistered';
export const gatewayJsonType = 'application/json;charset=UTF-8';
export const browserResumeForm = 'browser-resume';
export const browserCancelFlag = 'cancelledOnWebWaiting';
export const browserTimeoutFlag = 'webWaitingTimeout';
export const browserConfirmation = {
  pending: '0', approve: '1', completed: '2', declineCompleted: '3', decline: '4', canceled: '5',
} as const;
export type FinalBrowserConfirmation = (typeof browserConfirmation)['completed' | 'declineCompleted' | 'canceled'];
export const nativeResumeFormId = 'waitForAuthnForm';

// Cookies
export const sessionCookie = 'uaepass_simulator_session';
export const rememberedUsernameCookie = 'remembered_username';
export const rememberedUsernameMaxAge = 400 * 24 * 60 * 60;
export const prefillIdCookie = 'idn';
export const prefillIdMaxAge = 15 * 24 * 60 * 60;

// Lifetimes
export const requestLifetimeMs = 10 * 60 * 1000;
export const browserLoginLifetimeMs = 3 * 60 * 1000;
export const browserLoginContextLifetimeMs = 15 * 60 * 1000;
export const browserSsoIdleLifetimeMs = 15 * 60 * 1000;
export const approvedResumeLifetimeMs = 60 * 60 * 1000;
export const oauthConsentLifetimeMs = 60 * 60 * 1000;
export const openIdConsentLifetimeMs = 5 * 60 * 1000;
export const browserTerminalLifetimeMs = 60 * 60 * 1000;
export const approvalLifetimeMs = 5 * 60 * 1000;
export const browserFirstPollDelayMs = 3_000;
export const browserPollIntervalMs = 2_000;
export const codeLifetimeMs = 5 * 60 * 1000;
export const minimumRemainingCodeValidityMs = 1_000;
export const tokenLifetimeSeconds = 3600;
export const minimumRemainingAccessTokenValidityMs = 1_000;
