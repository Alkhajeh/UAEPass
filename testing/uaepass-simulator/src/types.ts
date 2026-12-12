// Shared shapes for the simulator's in-memory state and module contexts.
import type { createAuthState } from './auth/state.js';
import type { createOutcomes } from './auth/outcomes.js';
import type { AuthorizationResponseType } from './protocol/auth.js';
import type { createSigningReview } from './signing/review.js';

export type SigningLevel = 'qualified' | 'advanced';

export interface Profile {
  [claim: string]: string | undefined;
  uuid: string;
  sub: string;
  idn?: string;
}

export interface Persona {
  label: string;
  profile: Profile;
  /** Extra claims returned only for these scopes. */
  scopedClaims?: Record<string, Record<string, string>>;
  signingLevels: SigningLevel[];
}

export interface BrowserSession {
  id: string;
  browserState: string;
  persona: Persona;
  ssoExpiresAt: number;
  loggedOut?: true;
  signingLogin?: { relayState: string; response: string };
}

export type BrowserSessionLookup = (request: Request) => BrowserSession | undefined;

/** The fields the identity host carries between its sign-in pages. */
export type LoginFields = {
  client_id: string;
  redirect_uri: string;
  response_type: AuthorizationResponseType;
  state?: string;
  scope?: string;
  nonce?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  acr_values: string;
  ui_locales?: string;
  prompt?: string;
  response_mode?: string;
  authenticators: string;
  commonAuthCallerPath: string;
  forceAuth: string;
  isSaaSApp: string;
  passiveAuth: string;
  relyingParty: string;
  sessionDataKey: string;
  sp: string;
  tenantDomain: string;
  type: string;
  /** The browser or app approval transaction, once one exists. */
  trx?: string;
};

interface AuthorizationBase {
  nonce: string | undefined;
  returnState: { state?: string };
  scopes: string[];
  includeAuthTime: boolean;
  invalidClaims: boolean;
  consentQuery?: string;
  notice: string | undefined;
  expiresAt: number;
  /** Set when the user approved and the request may return a code. */
  approved?: boolean;
  /** Set when the request timed out and now only shows the retry page. */
  retryUrl?: URL;
}

/** The browser waiting page, from the moment the user picks an account. */
export interface BrowserApproval {
  persona: Persona;
  /** The transaction the waiting page polls. Also sent as the `trx` login field. */
  trx: string;
  /** When the browser gives up and the provider stops accepting browser approvals. */
  browserWaitDeadline: number;
  /** When the simulated phone stops accepting a decision for this request. */
  phoneDeadline: number;
  /** The simulated phone's decision. */
  result?: 'approve' | 'decline';
  resumedBeforeDecision?: true;
}

/** A browser sign-in. `approval` exists once the user has picked an account. */
export interface BrowserAuthorization extends AuthorizationBase {
  native: false;
  loginFields: LoginFields;
  entryUrl: URL;
  /** The account form's interaction ID. */
  loginInteraction: string;
  loginDeadline: number;
  remember?: boolean;
  wrongIdentifier?: boolean;
  approval?: BrowserApproval;
  signingLogin?: true;
}

/** An installed-app sign-in. `appResponse` exists once the app has answered. */
export interface NativeAuthorization extends AuthorizationBase {
  native: true;
  loginFields: LoginFields & { trx: string };
  /** When the app stops accepting a decision. */
  nativeDeadline: number;
  appResponse?: { persona: Persona; result: 'success' | 'failure' };
  /** The synthetic view state issued when the browser returns from the app. */
  nativeViewState?: string;
}

/** One sign-in request, from /oauth2/authorize until it issues a code or ends. */
export type Authorization = BrowserAuthorization | NativeAuthorization;

export interface CodeGrant {
  clientId: string;
  redirectUri: string;
  persona: Persona;
  scopes: string[];
  nonce: string | undefined;
  codeChallenge: string | undefined;
  authTime?: number;
  invalidClaims?: boolean;
  disposition?: 'inactive' | 'revoked';
  sessionId: string;
  sessionClaims?: 'isk' | 'none';
  acr: string;
  expiresAt: number;
}

export interface AccessToken {
  clientId: string;
  value: string;
  persona: Persona;
  scopes: string[];
  expiresAt: number;
}

export interface AuthConfig {
  face?: { clientId: string; credentials: string; redirectOrigins: ReadonlyMap<string, string> };
  clientId: string;
  clientSecret: string;
  redirectOrigins: ReadonlyMap<string, string>;
  logoutRedirectUris: ReadonlySet<string>;
  origin: string;
  identityOrigin: string;
  now: () => number;
  browserWaitSeconds: number;
  credentials: string;
  sessionAttributes: string;
}

export type AuthState = ReturnType<typeof createAuthState>;
export type AuthOutcomes = ReturnType<typeof createOutcomes>;
export type AuthContext = AuthConfig & AuthState & AuthOutcomes;

export type ReviewStage =
  | 'opening' | 'account-return' | 'agreement' | 'preparing' | 'prepared' | 'consent' | 'returning' | 'result-return' | 'complete';

/** The hosted review's progress for one signing job. */
export interface Review {
  token: string;
  session: BrowserSession;
  stage: ReviewStage;
  /** The one-use result the browser has been sent to return. */
  pendingReturn?: { code: string; state: string } | { error: string; state: string };
  cancelIid?: string;
}

export type JobStatus = 'pending' | 'finished' | 'canceled' | 'failed';
export type SigningLocale = 'en-US' | 'ar-AE';

/** One signer process. */
export interface Job {
  id: string;
  documentId: string;
  documentSignerId: string;
  taskId: string;
  identityId: string;
  finishCallbackUrl: string;
  level: SigningLevel | undefined;
  hasLabels: boolean;
  field: string;
  /** The signer parameters exactly as the relying party sent them. */
  parameters: unknown;
  filename: string;
  originalPdf: Buffer;
  locale: SigningLocale;
  status: JobStatus;
  policy: string;
  hasCrossReference: boolean;
  review?: Review;
  interactionId?: string;
  viewState?: string;
  phoneExpiresAt?: number;
  phoneDecision?: 'sign' | 'decline';
  qualifiedRejected?: boolean;
  signedPdf?: Buffer;
}

/** A job whose hosted review has started. */
export type StartedJob = Job & { review: Review };

/** A job whose signature consent page has opened. */
export type ConsentJob = StartedJob & { interactionId: string; viewState: string };

export function isStarted(job: Job): job is StartedJob {
  return job.review !== undefined;
}

export function hasConsent(job: Job): job is ConsentJob {
  return job.review !== undefined && job.interactionId !== undefined && job.viewState !== undefined;
}

/** What SOAP verification reports for a PDF the simulator signed. */
export interface SignatureEvidence {
  field: string;
  signerLabel: string;
  /** The signer's Emirates ID, which verification reports as the certificate serial number. */
  signerIdn: string;
  signedAt: string;
  signedPdf: Buffer;
  finalizedPdf: Buffer;
}

export type VerificationOutcome = 'valid' | 'invalid' | 'wrong-signer';
export type QualifiedApprovalOutcome = 'approve' | 'reject-once';

export interface SigningContext {
  finishCallbackOrigins: ReadonlyMap<string, string>;
  providerOrigin: string;
  now: () => number;
  qualifiedApprovalOutcome: QualifiedApprovalOutcome;
  browserSession: BrowserSessionLookup;
  credentials: string;
  /** Token value to expiry time. */
  tokens: Map<string, number>;
  processes: Map<string, Job>;
  /** Consent interaction ID to job. */
  consents: Map<string, ConsentJob>;
  /** Qualified form view state to job. */
  qualifiedViews: Map<string, ConsentJob>;
  /** Document ID to job, or null after the process is deleted. */
  documents: Map<string, Job | null>;
  /** PDF key to simulated signature evidence or a canceled signature placeholder. */
  validationPdfs: Map<string, SignatureEvidence | 'canceled'>;
  /** True when the job exists and belongs to this browser session. */
  canAccess: (job: Job | undefined, session: BrowserSession | undefined) => job is Job;
  review: ReturnType<typeof createSigningReview>;
}

/** An HTTP handler. Route parameters from a pattern follow the URL. */
export type Handler = (request: Request, url: URL, ...params: string[]) => Response | Promise<Response>;
