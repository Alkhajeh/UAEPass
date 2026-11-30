import { createHash, randomUUID } from 'node:crypto';
import { browserLoginContextLifetimeMs } from '../protocol/auth.js';
import {
  authenticationPath, consentScope, flowPath, gatewayPath, identityPath, reviewDocumentPath, reviewPath, reviewProfileScope,
  signingLoaPath, signingSamlPath, signingSamlReplyPath, signingSamlSsoPath,
} from '../protocol/signing.js';
import { allow, cookieValue, type Fields, jsonError, lookup, mediaType, redirect, sameForm, singleValue } from '../shared/http.js';
import { type BrowserSession, type BrowserSessionLookup, isStarted, type Job, type SigningLocale, type StartedJob } from '../types.js';
import { html } from '../ui/html.js';
import { hiddenFields, page } from '../ui/page.js';

// The hosted signing review: account selection, document agreement, and the OAuth
// hops around consent. One navigation per browser session is in flight at a time.

const accountFormId = 'signing-account';
const agreementLinkId = 'continue-review';
const signingLoginCookie = 'uaepass_simulator_signing_login';
const navigationLifetimeMs = 5 * 60 * 1000;
const reviewText = {
  'en-US': {
    language: 'en', agreementTitle: 'Document agreement', review: 'Review the document before continuing to sign.',
    open: 'Open the document', agree: 'I have read the document and agree to sign it.', next: 'Continue', cancel: 'Cancel',
    identity: 'Select a signing identity', preparing: 'Preparing the signing request',
    waiting: 'Waiting to open signature approval.', continueApproval: 'Continue to signature approval', opening: 'Opening signing',
    loginCanceled: 'Sign-in was canceled', retryLogin: 'Try signing in again',
  },
  'ar-AE': {
    language: 'ar', agreementTitle: 'الموافقة على المستند', review: 'راجع المستند قبل متابعة التوقيع.',
    open: 'فتح المستند', agree: 'قرأت المستند وأوافق على توقيعه.', next: 'استمرار', cancel: 'إلغاء',
    identity: 'اختر هوية للتوقيع', preparing: 'جارٍ إعداد طلب التوقيع',
    waiting: 'بانتظار فتح صفحة الموافقة على التوقيع.', continueApproval: 'متابعة الموافقة على التوقيع', opening: 'جارٍ فتح التوقيع',
    loginCanceled: 'أُلغي تسجيل الدخول', retryLogin: 'حاول تسجيل الدخول مرة أخرى',
  },
};

const get = (target: string, url: URL, fields?: Record<string, string>) => redirect(new URL(target, url), fields, undefined, 302);
const invalid = () => jsonError(400, 'invalid_request');

/** Like sameForm, but each expected value must also be non-empty. */
function sameFields(fields: Fields, expected: Record<string, string>): boolean {
  return Object.values(expected).every(Boolean) && sameForm(fields, expected);
}

function documentAgreement(job: StartedJob) {
  const copy = reviewText[job.locale];
  return page(copy.agreementTitle, html`<p>${copy.review}</p>
<a class="document-link" href="${reviewDocumentPath}?x_correlation_id=${job.id}" target="_blank" rel="noopener">${copy.open}</a>
<p><bdi>${job.filename}</bdi></p>
<form method="get" action="${reviewPath}">
  <input type="hidden" name="csrf_token" value="${job.review.token}">
  <input type="hidden" name="show_signing_details" value="false">
  <label class="agreement"><input type="checkbox" name="agree" value="true" required> ${copy.agree}</label>
  <div class="actions">
    <button id="continueButton">${copy.next}</button>
    <button id="cancelButton" form="cancel-agreement" name="decision" value="cancel">${copy.cancel}</button>
  </div>
</form>
<form id="cancel-agreement" method="post" action="${reviewPath}?csrf_token=${job.review.token}"></form>`, job.appOrigin, 'signing', { language: copy.language });
}

function identityCancelFields(token: string, cancelIid: string): Record<string, string> {
  return { csrf_token: token, error: 'cancel', iid: cancelIid };
}

function selectSigningIdentity(job: StartedJob) {
  const { review } = job;
  const copy = reviewText[job.locale];
  const cancelIid = review.cancelIid ??= randomUUID().replaceAll('-', '').slice(0, 9);
  const cancel = `${reviewPath}?${new URLSearchParams(identityCancelFields(review.token, cancelIid))}`;
  const response = page(copy.identity, html`<p><a href="${cancel}">${copy.cancel}</a></p>`, job.appOrigin, 'signing', { language: copy.language });
  response.headers.set('Content-Type', 'text/html;charset=UTF-8');
  return response;
}

function waitingForAgreement(job: StartedJob) {
  const copy = reviewText[job.locale];
  const ready = `${reviewPath}?csrf_token=${job.review.token}`;
  return page(copy.preparing, html`<p role="status">${copy.waiting}</p>
<a id="${agreementLinkId}" href="${ready}">${copy.continueApproval}</a>`, job.appOrigin, 'standard', {
    language: copy.language, connectToSelf: true,
    script: `
const target = document.getElementById('${agreementLinkId}').href;
const poll = new URL(target);
poll.searchParams.set('_', String(Date.now()));
fetch(poll).then(response => {
  if (response.ok) window.location.assign(target);
});`,
  });
}

function accountForm(job: Job, fields: Record<string, string>, action = authenticationPath) {
  const copy = reviewText[job.locale];
  const inputs = hiddenFields(fields);
  return page(copy.opening, html`<form id="${accountFormId}" method="post" action="${action}">
${inputs}
<noscript><button>${copy.next}</button></noscript>
</form>`, job.appOrigin, 'standard', {
    language: copy.language,
    script: `document.getElementById('${accountFormId}').submit();`,
  });
}

const navigationPath = {
  gateway: gatewayPath,
  identity: identityPath,
  account: authenticationPath,
  'account-form': authenticationPath,
  'account-before-assurance': authenticationPath,
  'signed-account-form': authenticationPath,
  'assurance-form': signingLoaPath,
  'assurance-return': signingLoaPath,
  flow: flowPath,
};

const hostedReviewPaths = new Set([
  reviewPath, ...Object.values(navigationPath), signingSamlPath, signingSamlSsoPath, signingSamlReplyPath,
]);

type NavigationStep =
  | { name: 'gateway' | 'identity' | 'account' | 'assurance-return' | 'flow' }
  | { name: 'account-form' | 'account-before-assurance' | 'signed-account-form'; form: Record<string, string> }
  | { name: 'assurance-form'; form: Record<string, string> };

/** A trip through the provider's OAuth gateway, for the review or for consent. */
interface GatewayNavigation {
  job: StartedJob;
  purpose: 'review' | 'consent';
  /** The authorization request's query fields, repeated on each gateway hop. */
  fields: Record<string, string>;
  step: NavigationStep;
}

/** The return trip to the review after a consent decision. */
interface ReturnNavigation {
  job: StartedJob;
  purpose: 'return';
  step: { name: 'account' | 'flow' };
}

/** The browser's current hop through the provider's OAuth pages for one job. */
type Navigation = GatewayNavigation | ReturnNavigation;

interface SigningLogin {
  job: Job;
  token: string;
  relayState: string;
  samlRequest: string;
  /** The next route before the review can be bound to a signed-in session. */
  path: typeof gatewayPath | typeof identityPath | typeof authenticationPath |
    typeof signingSamlPath | typeof signingSamlSsoPath | typeof signingSamlReplyPath;
  fields: Record<string, string>;
  expiresAt: number;
}

export interface SigningReviewOptions {
  clientId: string;
  processes: Map<string, Job>;
  browserSession: BrowserSessionLookup;
  startSigningLogin: (callback: URL, relayState: string, appOrigin: string, locale: SigningLocale) => Response;
  identityOrigin: string;
  providerOrigin: string;
  now: () => number;
  openConsent: (job: StartedJob, url: URL) => Response;
  finish: (job: Job) => Response;
}

export function createSigningReview({
  clientId, processes, browserSession, startSigningLogin, identityOrigin, providerOrigin, now, openConsent, finish,
}: SigningReviewOptions) {
  const reviews = new Map<string, Job>();
  const navigations = new WeakMap<BrowserSession, { navigation: Navigation; expiresAt: number }>();
  // Once reviews overlap, keep bare gateway URLs reserved for their original job.
  // Even after expiry or deletion, an older tab can still follow a saved redirect.
  const bareHopOwners = new WeakMap<BrowserSession, { token: string; shared: boolean }>();
  const signingLogins = new Map<string, SigningLogin>();
  const signingSessions = new WeakSet<BrowserSession>();
  const owns = (job: Job | undefined, session: BrowserSession | undefined): job is StartedJob =>
    Boolean(session && job?.review?.session === session && processes.get(job.id) === job);

  function activeNavigation(session: BrowserSession) {
    const entry = navigations.get(session);
    if (entry && entry.expiresAt > now()) return entry.navigation;
    navigations.delete(session);
  }

  function beginNavigation(navigation: Navigation) {
    navigations.set(navigation.job.review.session, { navigation, expiresAt: now() + navigationLifetimeMs });
  }

  function authorizationFields(job: Job, url: URL, token: string, purpose: GatewayNavigation['purpose']) {
    const fields: Record<string, string> = {
      client_id: clientId,
      redirect_uri: new URL(`${reviewPath}?csrf_token=${token}`, url).href,
      response_type: 'code',
      scope: purpose === 'consent' ? consentScope : reviewProfileScope,
      state: randomUUID(),
      ui_locales: job.locale,
      x_correlation_id: job.id,
    };
    if (purpose === 'consent') Object.assign(fields, {
      digests_summary: createHash('sha256').update(job.originalPdf).digest('base64'),
      digests_summary_algorithm: 'sha256',
      sign_identity_id: job.identityId,
    });
    return fields;
  }

  function startAuthorization(job: StartedJob, url: URL, purpose: GatewayNavigation['purpose']) {
    const fields = authorizationFields(job, url, job.review.token, purpose);
    beginNavigation({ job, purpose, step: { name: 'gateway' }, fields });
    return get(gatewayPath, url, fields);
  }

  function bindReview(job: Job, session: BrowserSession, token: string = randomUUID()) {
    const started = Object.assign(job, { review: job.review ?? { token, session, stage: 'opening' } });
    const owner = bareHopOwners.get(session);
    if (!owner) bareHopOwners.set(session, { token: started.review.token, shared: false });
    else if (owner.token !== started.review.token) owner.shared = true;
    reviews.set(started.review.token, started);
    return started;
  }

  function hopFields(job: StartedJob) {
    if (bareHopOwners.get(job.review.session)?.token !== job.review.token) return { csrf_token: job.review.token };
  }

  function finishReview(job: StartedJob) {
    const { session, token } = job.review;
    reviews.delete(token);
    const owner = bareHopOwners.get(session);
    if (owner?.token === token && !owner.shared) bareHopOwners.delete(session);
    return finish(job);
  }

  function startReviewLogin(request: Request, job: Job, url: URL) {
    const time = now();
    for (const [key, login] of signingLogins) {
      if (login.expiresAt <= time) signingLogins.delete(key);
    }
    const current = cookieValue(request, signingLoginCookie);
    const key = current && signingLogins.has(current) ? current : randomUUID();
    const token = randomUUID();
    const fields = authorizationFields(job, url, token, 'review');
    signingLogins.set(key, {
      job, token, fields, relayState: randomUUID(), samlRequest: randomUUID(),
      path: gatewayPath, expiresAt: time + browserLoginContextLifetimeMs,
    });
    const response = get(gatewayPath, url, fields);
    const domain = identityOrigin === providerOrigin ? '' : '; Domain=uaepass.ae';
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    response.headers.set('Set-Cookie', `${signingLoginCookie}=${key}; Path=/; HttpOnly; SameSite=Lax${secure}${domain}`);
    return response;
  }

  async function finishReviewLogin(request: Request, url: URL, key: string, login: SigningLogin, session: BrowserSession | undefined) {
    const { job, relayState } = login;
    if (request.method === 'GET' && singleValue(url.searchParams, 'state') === relayState &&
        singleValue(url.searchParams, 'error') === 'cancelledOnApp') {
      signingLogins.delete(key);
      const copy = reviewText[job.locale];
      const retry = `${reviewPath}?${new URLSearchParams({ signerProcessId: job.id })}`;
      return page(copy.loginCanceled, html`<a href="${retry}">${copy.retryLogin}</a>`, job.appOrigin, 'standard', { language: copy.language });
    }
    if (request.method !== 'POST') return allow('POST');
    if (!session?.signingLogin || session.signingLogin.relayState !== relayState || url.search ||
        mediaType(request) !== 'application/x-www-form-urlencoded') return invalid();
    const fields = await request.formData();
    // A login can be replaced or consumed while the browser's form is being read.
    if (browserSession(request) !== session || session.ssoExpiresAt <= now() ||
        signingLogins.get(key) !== login || login.expiresAt <= now() || job.review || job.status !== 'pending' ||
        !sameFields(fields, { RelayState: relayState, SAMLResponse: session.signingLogin.response })) return invalid();
    if (activeNavigation(session)) return jsonError(409, 'signing_in_progress');
    signingLogins.delete(key);
    delete session.signingLogin;
    const started = bindReview(job, session, login.token);
    const form = { response: randomUUID() };
    beginNavigation({
      job: started, fields: login.fields, purpose: 'review', step: { name: 'account-before-assurance', form },
    });
    return accountForm(started, form);
  }

  async function advanceReviewLogin(request: Request, url: URL, key: string, login: SigningLogin, session: BrowserSession | undefined) {
    if (login.path === signingSamlReplyPath) return finishReviewLogin(request, url, key, login, session);
    const method = login.path === signingSamlPath ? 'POST' : 'GET';
    if (request.method !== method) return allow(method);

    const { job, relayState, samlRequest } = login;
    const bridgeFields = { request: samlRequest, x_correlation_id: job.id };
    const samlFields = { SAMLRequest: samlRequest, RelayState: relayState };
    switch (login.path) {
      case gatewayPath:
      case identityPath: {
        if (!sameFields(url.searchParams, login.fields)) return invalid();
        const fromGateway = login.path === gatewayPath;
        login.path = fromGateway ? identityPath : authenticationPath;
        return get(login.path, url, fromGateway ? login.fields : undefined);
      }
      case authenticationPath:
        if (url.search) return invalid();
        login.path = signingSamlPath;
        return accountForm(job, bridgeFields, signingSamlPath);
      case signingSamlPath: {
        if (url.search || mediaType(request) !== 'application/x-www-form-urlencoded') return invalid();
        const fields = await request.formData();
        if (signingLogins.get(key) !== login || login.path !== signingSamlPath || !sameFields(fields, bridgeFields)) return invalid();
        login.path = signingSamlSsoPath;
        return get(signingSamlSsoPath, new URL(identityOrigin), samlFields);
      }
      case signingSamlSsoPath:
        if (url.origin !== identityOrigin || !sameFields(url.searchParams, samlFields)) return invalid();
        login.path = signingSamlReplyPath;
        return startSigningLogin(new URL(signingSamlReplyPath, providerOrigin), relayState, job.appOrigin, job.locale);
    }
  }

  function enterReview(request: Request, url: URL, session: BrowserSession | undefined) {
    const id = singleValue(url.searchParams, 'signerProcessId');
    const job = lookup(processes, id);
    if (!job || (job.review && job.review.session !== session)) {
      return jsonError(404, 'unknown_process');
    }
    if (job.status !== 'pending' && job.review?.stage !== 'returning') return jsonError(409, 'already_decided');
    if (url.searchParams.has('cookieCheck') &&
        (singleValue(url.searchParams, 'cookieCheck') !== 'yes' || url.searchParams.size !== 2)) return invalid();
    if (!session || (!job.review && session.ssoExpiresAt <= now())) {
      return url.searchParams.has('cookieCheck') ? startReviewLogin(request, job, url)
        : get(reviewPath, url, { cookieCheck: 'yes', signerProcessId: job.id });
    }
    if (isStarted(job) && job.review.stage === 'returning') {
      if (activeNavigation(session)) return jsonError(409, 'already_decided');
      return startReturn(job, url);
    }
    // Consent opens from the review, so a job with consent has one.
    if (job.interactionId && isStarted(job)) return openConsent(job, url);
    if (job.review && ['agreement', 'preparing', 'prepared'].includes(job.review.stage)) {
      return get(reviewPath, url, { csrf_token: job.review.token });
    }
    const navigation = activeNavigation(session);
    if (navigation && navigation.job !== job) return jsonError(409, 'signing_in_progress');
    if (!signingSessions.has(session) && !url.searchParams.has('cookieCheck')) {
      return get(reviewPath, url, { cookieCheck: 'yes', signerProcessId: job.id });
    }
    return startAuthorization(bindReview(job, session), url, 'review');
  }

  function authorize(request: Request, url: URL, session: BrowserSession, navigation: Navigation) {
    if (request.method !== 'GET') return allow('GET');
    // Return trips never use the gateway paths.
    if (navigation.purpose === 'return' || !sameFields(url.searchParams, navigation.fields)) return invalid();
    if (url.pathname === gatewayPath) {
      navigation.step = { name: 'identity' };
      return get(identityPath, url, navigation.fields);
    }
    const usesFlow = navigation.purpose === 'review' ? signingSessions.has(session) : navigation.job.level === 'qualified';
    navigation.step = { name: usesFlow ? 'flow' : 'account' };
    return get(navigationPath[navigation.step.name], url, hopFields(navigation.job));
  }

  function showConsent({ job }: Navigation, session: BrowserSession, url: URL) {
    navigations.delete(session);
    job.review.stage = 'consent';
    return openConsent(job, url);
  }

  async function authenticate(request: Request, url: URL, session: BrowserSession, navigation: Navigation) {
    const { job } = navigation;
    if (request.method === 'GET') {
      if (navigation.purpose === 'consent') return showConsent(navigation, session, url);
      if (navigation.purpose === 'return') {
        navigation.step = { name: 'flow' };
        return get(flowPath, url, hopFields(job));
      }
      const step = navigation.step;
      if ('form' in step) return accountForm(job, step.form);
      const form = { response: randomUUID() };
      navigation.step = { name: 'account-form', form };
      return accountForm(job, form);
    }
    if (request.method !== 'POST' || navigation.purpose !== 'review') {
      return allow(navigation.purpose === 'review' ? 'GET, POST' : 'GET');
    }
    if (mediaType(request) !== 'application/x-www-form-urlencoded') {
      return jsonError(415, 'invalid_request');
    }
    const form = await request.formData();
    const step = navigation.step;
    if (!owns(job, browserSession(request)) || activeNavigation(session) !== navigation ||
        !('form' in step) || !sameFields(form, step.form)) return invalid();
    if (step.name === 'account-before-assurance') {
      const nextForm = { request: randomUUID(), x_correlation_id: job.id };
      navigation.step = { name: 'assurance-form', form: nextForm };
      return accountForm(job, nextForm, signingLoaPath);
    }
    if (step.name === 'account-form') {
      const nextForm = { response: randomUUID(), signature: randomUUID() };
      navigation.step = { name: 'signed-account-form', form: nextForm };
      return accountForm(job, nextForm);
    }
    if (step.name !== 'signed-account-form') return invalid();
    navigation.step = { name: 'flow' };
    return get(flowPath, url, hopFields(job));
  }

  async function levelOfAssurance(request: Request, url: URL, session: BrowserSession, navigation: Navigation) {
    if (navigation.purpose !== 'review') return invalid();
    if (request.method === 'GET') {
      if (navigation.step.name !== 'assurance-return') return invalid();
      const form = { response: randomUUID(), signature: randomUUID() };
      navigation.step = { name: 'signed-account-form', form };
      return accountForm(navigation.job, form);
    }
    if (request.method !== 'POST') return allow('GET, POST');
    if (mediaType(request) !== 'application/x-www-form-urlencoded') return jsonError(415, 'invalid_request');
    const form = await request.formData();
    const step = navigation.step;
    if (!owns(navigation.job, browserSession(request)) || activeNavigation(session) !== navigation ||
        step.name !== 'assurance-form' || !sameFields(form, step.form)) return invalid();
    navigation.step = { name: 'assurance-return' };
    return get(signingLoaPath, url, hopFields(navigation.job));
  }

  function deliverResult(request: Request, url: URL, session: BrowserSession, navigation: Navigation) {
    if (request.method !== 'GET') return allow('GET');
    const { purpose, job: { review } } = navigation;
    if (purpose === 'consent') return showConsent(navigation, session, url);
    const requestState = navigation.purpose === 'return' ? undefined : navigation.fields.state;
    const callback = { code: randomUUID(), state: requestState ?? randomUUID() };
    review.pendingReturn = callback;
    review.stage = purpose === 'review' ? 'account-return' : 'result-return';
    navigations.delete(session);
    return get(reviewPath, url, { code: callback.code, csrf_token: review.token, state: callback.state });
  }

  async function reviewPage(request: Request, url: URL, session: BrowserSession | undefined) {
    const query = url.searchParams;
    const token = singleValue(query, 'csrf_token');
    if (request.method === 'GET' && !query.has('csrf_token')) return enterReview(request, url, session);
    const job = lookup(reviews, token);
    if (token === undefined || !session || !owns(job, session)) return jsonError(404, 'unknown_process');
    const { review } = job;

    if (request.method === 'POST') {
      if (!job.level || review.stage !== 'agreement' || query.size !== 1 ||
          mediaType(request) !== 'application/x-www-form-urlencoded') return invalid();
      const fields = await request.formData();
      if (!owns(job, browserSession(request)) || job.status !== 'pending' || review.stage !== 'agreement' ||
          !sameFields(fields, { decision: 'cancel' })) return invalid();
      job.status = 'canceled';
      return finishReview(job);
    }
    if (request.method !== 'GET') return allow('GET, POST');
    if (!job.hasLabels && review.stage === 'agreement' && query.has('error')) {
      if (!review.cancelIid || !sameFields(query, identityCancelFields(token, review.cancelIid))) return invalid();
      job.status = 'canceled';
      return finishReview(job);
    }
    if (review.pendingReturn) {
      const pending = review.pendingReturn;
      if (!sameFields(query, { csrf_token: token, ...pending })) return invalid();
      delete review.pendingReturn;
      if ('error' in pending) {
        return finishReview(job);
      }
      if (review.stage === 'account-return') {
        signingSessions.add(session);
        review.stage = 'agreement';
      } else {
        review.stage = 'complete';
      }
      return get(reviewPath, url, { csrf_token: token });
    }
    if (query.has('agree')) {
      if (!job.level || review.stage !== 'agreement' ||
          !sameFields(query, { agree: 'true', csrf_token: token, show_signing_details: 'false' })) return invalid();
      review.stage = 'preparing';
      return waitingForAgreement(job);
    }
    if (query.has('_')) {
      if (!['preparing', 'prepared'].includes(review.stage) ||
          query.size !== 2 || !singleValue(query, '_')) return invalid();
      review.stage = 'prepared';
      return new Response(null, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (query.size !== 1) return invalid();
    switch (review.stage) {
      case 'agreement': {
        if (job.hasLabels && !job.level) {
          job.status = 'failed';
          return finishReview(job);
        }
        return job.level ? documentAgreement(job) : selectSigningIdentity(job);
      }
      case 'preparing': return waitingForAgreement(job);
      case 'prepared': {
        const navigation = activeNavigation(session);
        if (navigation && navigation.job !== job) return jsonError(409, 'signing_in_progress');
        return startAuthorization(job, url, 'consent');
      }
      case 'complete':
        return finishReview(job);
      default: return invalid();
    }
  }

  function completeConsent(job: StartedJob, url: URL, error?: string) {
    const { review } = job;
    if (error) {
      const failure = { error, state: randomUUID() };
      review.pendingReturn = failure;
      return get(reviewPath, url, { csrf_token: review.token, error, state: failure.state });
    }
    job.review.stage = 'returning';
    return startReturn(job, url);
  }

  function startReturn(job: StartedJob, url: URL) {
    const name = job.level === 'qualified' ? 'flow' : 'account';
    beginNavigation({ job, purpose: 'return', step: { name } });
    return get(navigationPath[name], url, hopFields(job));
  }

  function remove(job: Job) {
    for (const [key, login] of signingLogins) {
      if (login.job === job) signingLogins.delete(key);
    }
    if (!job.review) return;
    const { token, session } = job.review;
    reviews.delete(token);
    if (navigations.get(session)?.navigation.job === job) navigations.delete(session);
  }

  return {
    completeConsent,
    canReturn: (job: StartedJob) => !activeNavigation(job.review.session),
    remove,
    handle(request: Request, url: URL): Response | Promise<Response> | undefined {
      const path = url.pathname;
      if (!hostedReviewPaths.has(path)) return;
      const session = browserSession(request);
      if (path === reviewPath) return reviewPage(request, url, session);
      const key = cookieValue(request, signingLoginCookie);
      const login = key && signingLogins.get(key);
      if (key && login && login.path === path && login.job.status === 'pending' && !login.job.review &&
          login.expiresAt > now()) return advanceReviewLogin(request, url, key, login, session);
      const navigation = session && activeNavigation(session);
      if (!session || !navigation || !owns(navigation.job, session) || navigationPath[navigation.step.name] !== path) {
        return jsonError(404, 'unknown_process');
      }
      if (path === gatewayPath || path === identityPath) return authorize(request, url, session, navigation);
      const expected = request.method === 'GET' && hopFields(navigation.job);
      if (expected) {
        if (!sameFields(url.searchParams, expected)) return jsonError(404, 'unknown_process');
      } else if (url.search) return invalid();
      if (path === signingLoaPath) return levelOfAssurance(request, url, session, navigation);
      return path === authenticationPath ? authenticate(request, url, session, navigation) :
        deliverResult(request, url, session, navigation);
    },
  };
}
