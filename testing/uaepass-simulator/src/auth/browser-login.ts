import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import {
  approvalLifetimeMs, approvalPath, browserCancelFlag, browserConfirmation, browserPhonePath, browserResumeForm, browserTimeoutFlag,
  commonAuthPath, gatewayJsonType, loginButton, prefillIdCookie, prefillIdMaxAge, rememberedUsernameCookie,
  rememberMeField, rememberMeValue, requestLifetimeMs, retryPath, simulatedLoginMarker, transactionStatusPath, unregisteredAccount,
} from '../protocol/auth.js';
import { signingSamlSsoPath } from '../protocol/signing.js';
import { personas } from '../personas.js';
import { cookieValue, declaredCharset, found, jsonError, mediaType, redirect, sameForm, singleValue } from '../shared/http.js';
import { html } from '../ui/html.js';
import { hiddenFields, page } from '../ui/page.js';
import { simulatedPhone } from '../ui/phone.js';
import { loginContextUrl } from './login-context.js';
import { authorizationRedirect, expiredPrefillCookie, postAuthenticationCookies, redirectApprovedAuthorization, waitingContextError } from './outcomes.js';
import { browserLoginScript, browserPollingScript } from './scripts.js';
import { browserSignInText, personaPicker, signInLanguage } from './text.js';
import type { AuthContext, BrowserAuthorization } from '../types.js';


// Browser sign-in: account picker, approval page with the simulated phone, polling, and the resume form.

function browserLoginFields(sessionDataKey: string, iid: string) {
  return { iid, tocommonauth: 'true', password: simulatedLoginMarker, sessionDataKey };
}

function browserResumeFields(sessionDataKey: string, cancelOnWeb = ''): Record<string, string> {
  return { username: '', cancelOnWeb, tocommonauth: 'true', password: '', sessionDataKey };
}

function browserPageHeaders(response: Response) {
  response.headers.set('Content-Type', 'text/html;charset=UTF-8');
  response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
}

function browserWaitingUrl(authorization: BrowserAuthorization, trx: string) {
  const target = new URL(authorization.entryUrl);
  target.pathname = approvalPath;
  target.searchParams.delete('authenticators');
  target.searchParams.set('trx', trx);
  target.searchParams.set('authenticators', authorization.loginFields.authenticators);
  return target;
}

export function createBrowserLogin(ctx: AuthContext) {
  const {
    identityOrigin, now, browserWaitSeconds, browserTransactions, activeAuthorization,
    cancelAuthorization, cancellationRedirect, redirectExpiredAuthorization, resumeCancellation,
  } = ctx;

  function login(request: Request, url: URL) {
    const id = singleValue(url.searchParams, 'sessionDataKey');
    const authorization = activeAuthorization(id);
    if (id === undefined || !authorization) return loginWithoutContext(url);
    if (authorization.native) return jsonError(400, 'invalid_request');
    if (authorization.retryUrl) return found(authorization.retryUrl);
    const language = signInLanguage(authorization.loginFields.ui_locales);
    const copy = browserSignInText[language];
    const notice = authorization.notice === undefined ? undefined
      : copy.notices[authorization.notice as keyof typeof copy.notices];
    const remembered = cookieValue(request, rememberedUsernameCookie);
    const idn = cookieValue(request, prefillIdCookie);
    const rememberedPersona = (remembered !== undefined && personas.has(remembered)) || remembered === unregisteredAccount ? remembered
      : idn && [...personas.entries()].find(([, persona]) => persona.profile.idn === idn)?.[0];
    const prefilled = authorization.wrongIdentifier ? unregisteredAccount : rememberedPersona;
    const context = loginContextUrl(authorization.loginFields, true);
    const { iid, ...fields } = browserLoginFields(id, authorization.loginInteraction);
    const submitter = authorization.signingLogin ? html`id="${loginButton}"` : html`name="${loginButton}"`;
    const response = page(copy.loginTitle, html`<form method="post" action="${commonAuthPath}" data-login-context="${context}">
  ${authorization.wrongIdentifier ? html`<p class="login-notice" role="alert">${copy.wrongIdentifier}</p>`
    : notice ? html`<p class="login-notice" role="status">${notice}</p>` : ''}
  ${personaPicker('username', prefilled, language)}
  <label class="remember-account"><input type="checkbox" name="${rememberMeField}" value="${rememberMeValue}" checked> ${copy.remember}</label>
  ${hiddenFields({ iid })}
  <div class="actions"><button type="submit" ${submitter} value="${copy.loginValue}">${copy.loginValue}</button></div>
  ${hiddenFields(fields)}
</form>`, authorization.appOrigin, 'login', { language, script: browserLoginScript, connectToSelf: true });
    browserPageHeaders(response);
    return response;
  }

  function loginWithoutContext(url: URL) {
    const language = signInLanguage(url.searchParams.get('ui_locales'));
    const copy = browserSignInText[language];
    const { iid, ...fields } = browserLoginFields('', '');
    const response = page(copy.loginTitle, html`<form method="post" action="${commonAuthPath}">
  ${personaPicker('username', undefined, language)}
  <label class="remember-account"><input type="checkbox" name="${rememberMeField}" value="${rememberMeValue}" checked> ${copy.remember}</label>
  ${hiddenFields({ iid })}
  <div class="actions"><button type="submit" name="${loginButton}" value="${copy.loginValue}">${copy.loginValue}</button></div>
  ${hiddenFields(fields)}
</form>`, ctx.appOrigin, 'login', { language });
    browserPageHeaders(response);
    return response;
  }

  function approveSignIn(_request: Request, url: URL) {
    const id = singleValue(url.searchParams, 'sessionDataKey');
    const authorization = activeAuthorization(id);
    if (id === undefined || !authorization) return waitingContextError();
    if (authorization.native || !authorization.approval) return jsonError(400, 'invalid_request');
    if (authorization.retryUrl) return found(authorization.retryUrl);
    const { approval } = authorization;
    const language = signInLanguage(authorization.loginFields.ui_locales);
    const copy = browserSignInText[language];
    const personaLabel = approval.persona.label;
    const context = loginContextUrl(authorization.loginFields);
    const status = `${transactionStatusPath}?${new URLSearchParams({ trx: approval.trx })}`;
    const response = page(copy.approvalTitle, html`<form id="${browserResumeForm}" class="approval-panel" method="post"
  action="${commonAuthPath}" data-context="${context}" data-status="${status}"
  data-timeout="${Math.max(0, approval.browserWaitDeadline - now())}">
  ${hiddenFields(browserResumeFields(id))}
  <section class="request-details" aria-labelledby="request-heading">
    <p class="request-from">${copy.requestFrom} <strong><bdi>${personaLabel}</bdi></strong></p>
    <h2 id="request-heading">${copy.instructions}</h2>
    <p class="pending-status" role="status"><span class="waiting-indicator" aria-hidden="true"></span>${copy.waiting}</p>
  </section>
  ${simulatedPhone(copy.phoneTitle, personaLabel, 'approve', { formAction: browserPhonePath, language })}
  <button class="cancel-request" form="browser-cancel" value="cancel">${copy.cancel}</button>
</form>
<form id="browser-cancel" method="post" action="${commonAuthPath}">
  ${hiddenFields(browserResumeFields(id, browserCancelFlag))}
</form>`, authorization.appOrigin, 'approval', { language, script: browserPollingScript, connectToSelf: true });
    browserPageHeaders(response);
    return response;
  }

  function transactionStatus(_request: Request, url: URL) {
    const trx = url.searchParams.get('trx');
    const transaction = trx === null ? undefined : browserTransactions.get(trx);
    const desc = { ar: 'عملية ناجحة', en: 'SUCCESS' };
    const headers = { 'Content-Type': gatewayJsonType };
    const expired = transaction !== undefined && now() >= transaction.expiresAt;
    if (expired && trx !== null) browserTransactions.delete(trx);
    if (transaction?.terminal && !expired) {
      return Response.json({ code: '0', isConfirmed: transaction.terminal, desc }, { headers });
    }
    const authorization = activeAuthorization(transaction?.authorizationId);
    // Only an account that has been picked has a transaction.
    if (!authorization || authorization.native || !authorization.approval) {
      let error = 'Invalid input: trxId is Null';
      if (trx === '') error = 'java.lang.Exception: TrxId cannot be null';
      else if (trx !== null) error = `No record found for trxId ${trx}`;
      return Response.json({ code: '-1', desc: { Error: error } }, { headers });
    }
    const { result } = authorization.approval;
    return Response.json({
      code: '0',
      isConfirmed: result === 'approve' || result === 'decline' ? browserConfirmation[result] : browserConfirmation.pending,
      desc,
    }, { headers });
  }

  // The simulated phone's approve or decline button.
  async function browserDecision(request: Request) {
    if (mediaType(request) !== 'application/x-www-form-urlencoded') {
      return jsonError(415, 'invalid_request');
    }
    const form = await request.formData();
    const id = singleValue(form, 'sessionDataKey');
    const decision = singleValue(form, 'decision');
    const authorization = activeAuthorization(id);
    if (id === undefined || !authorization || authorization.native || !authorization.approval || authorization.approved ||
        now() >= authorization.approval.phoneDeadline || authorization.approval.result || (decision !== 'approve' && decision !== 'decline') ||
        !sameForm(form, { ...browserResumeFields(id), decision })) return jsonError(400, 'invalid_request');
    authorization.approval.result = decision;
    if (request.headers.get('X-Requested-With') === 'XMLHttpRequest') return new Response(null, { status: 204 });
    return redirect(browserWaitingUrl(authorization, authorization.approval.trx));
  }

  // POST /commonauth from the account picker.
  function submitLogin(request: Request, form: FormData, id: string, authorization: BrowserAuthorization) {
    const loginValue = browserSignInText[signInLanguage(authorization.loginFields.ui_locales)].loginValue;
    const required = {
      ...browserLoginFields(id, authorization.loginInteraction),
      ...((!authorization.signingLogin || form.has(loginButton)) && { [loginButton]: loginValue }),
    };
    if (Object.entries(required).some(([name, value]) => singleValue(form, name) !== value)) {
      return jsonError(400, 'invalid_request');
    }
    const started = now();
    if (!authorization.approval && started >= authorization.loginDeadline) {
      return authorization.retryUrl ? authorizationRedirect(authorization.retryUrl) : redirectExpiredAuthorization(id, authorization);
    }
    const username = form.get('username');
    if (typeof username !== 'string') {
      if (authorization.approval) return jsonError(400, 'invalid_request');
      const { sp, tenantDomain } = authorization.loginFields;
      return authorizationRedirect(new URL(retryPath, identityOrigin), { sp, tenantDomain, authFlowId: id });
    }
    const persona = personas.get(username) ?? [...personas.values()].find(({ profile }) =>
      username === profile.idn || username === profile.mobile ||
      username === profile.mobile?.replace(/^971(?=\d{9}$)/, '0') ||
      username.toLowerCase() === profile.email?.toLowerCase(),
    );
    if (authorization.approval) {
      if (persona !== authorization.approval.persona || authorization.approval.result !== undefined || authorization.retryUrl) {
        return jsonError(400, 'invalid_request');
      }
      authorization.approval.resumedBeforeDecision = true;
      return cancellationRedirect(authorization, {});
    }
    if (!persona) {
      authorization.wrongIdentifier = true;
      const charset = declaredCharset(request.headers.get('Content-Type'));
      // Staging decodes the low bytes again when the form uses its default or explicit UTF-8 charset.
      const decoded = charset === null || /^utf-?8$/i.test(charset) ? Buffer.from(username, 'latin1').toString('utf8') : username;
      const identifier = decoded.replace(/ +$/, '').replaceAll('+', ' ');
      const retry = new URL(authorization.entryUrl);
      retry.searchParams.set('retry', 'true');
      retry.searchParams.set('identifier', identifier);
      return authorizationRedirect(retry, {}, expiredPrefillCookie);
    }
    authorization.remember = form.get(rememberMeField) === rememberMeValue;
    const trx = randomUUID();
    authorization.loginFields.trx = trx;
    for (const [transactionId, transaction] of browserTransactions) {
      if (transaction.expiresAt <= started) browserTransactions.delete(transactionId);
    }
    authorization.approval = {
      persona, trx, browserWaitDeadline: started + browserWaitSeconds * 1000, phoneDeadline: started + approvalLifetimeMs,
    };
    authorization.expiresAt = started + requestLifetimeMs;
    browserTransactions.set(trx, { authorizationId: id, expiresAt: authorization.expiresAt });
    return authorizationRedirect(browserWaitingUrl(authorization, trx));
  }

  // POST /commonauth from the approval page: cancel, browser timeout, or the phone's decision.
  function resumeAuthorization(form: FormData, id: string, authorization: BrowserAuthorization) {
    const { approval } = authorization;
    if (!approval) return jsonError(400, 'invalid_request');
    const submittedDecision = sameForm(form, browserResumeFields(id));
    if (authorization.retryUrl) {
      return submittedDecision && approval.result === 'approve'
        ? authorizationRedirect(authorization.retryUrl) : jsonError(400, 'invalid_request');
    }
    if (sameForm(form, browserResumeFields(id, browserCancelFlag))) return cancelAuthorization(id, authorization, browserConfirmation.canceled);
    if (now() >= approval.browserWaitDeadline && sameForm(form, browserResumeFields(id, browserTimeoutFlag))) {
      return redirectExpiredAuthorization(id, authorization);
    }
    const { result } = approval;
    if (!submittedDecision) return jsonError(400, 'invalid_request');
    if (result === undefined) approval.resumedBeforeDecision = true;
    if (approval.resumedBeforeDecision) {
      // Staging closes the app sign-in but still reports the handset's eventual decision in polling.
      if (result === undefined && authorization.returnState.state !== undefined) return cancellationRedirect(authorization);
      const response = resumeCancellation(id, authorization, 'login_required', 'Authentication required');
      for (const cookie of postAuthenticationCookies(id)) response.headers.append('Set-Cookie', cookie);
      return response;
    }
    if (result === 'decline') return cancelAuthorization(id, authorization, browserConfirmation.declineCompleted);
    if (now() >= approval.browserWaitDeadline) return redirectExpiredAuthorization(id, authorization);
    authorization.approved = true;
    const idn = encodeURIComponent(approval.persona.profile.idn ?? '');
    let prefill: string | undefined;
    if (!authorization.remember) {
      prefill = expiredPrefillCookie.replace(`${prefillIdCookie}=`, `${prefillIdCookie}=${idn}`);
    } else if (idn) {
      const expiry = new Date(now() + prefillIdMaxAge * 1_000).toUTCString();
      const secure = identityOrigin.startsWith('https:') ? '; Secure' : '';
      prefill = `${prefillIdCookie}=${idn}; Max-Age=${prefillIdMaxAge}; Expires=${expiry}${secure}; SameSite=Strict`;
    }
    return redirectApprovedAuthorization(identityOrigin, id, prefill,
      authorization.signingLogin ? signingSamlSsoPath : undefined);
  }

  return { login, approveSignIn, transactionStatus, browserDecision, submitLogin, resumeAuthorization };
}
