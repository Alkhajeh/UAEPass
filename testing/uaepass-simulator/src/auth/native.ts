import { randomBytes } from 'node:crypto';
import {
  commonAuthPath, mobileWaitingPath, nativeDecisionPath, nativeResumeFormId,
} from '../protocol/auth.js';
import { personas } from '../personas.js';
import { found, jsonError, mediaType, redirect, singleValue } from '../shared/http.js';
import { html, joinHtml } from '../ui/html.js';
import { page } from '../ui/page.js';
import { loginContextUrl } from './login-context.js';
import { authorizationRedirect, expiredPrefillCookie, redirectApprovedAuthorization, waitingContextError } from './outcomes.js';
import { loginContextScript } from './scripts.js';
import { personaPicker, signInLanguage, type SignInLanguage } from './text.js';
import type { AuthContext, NativeAuthorization } from '../types.js';

// Installed-app sign-in: the uaepass:// handoff page, the simulated app response, and the resume form.
export function createNative(ctx: AuthContext) {
  const { identityOrigin, now, activeAuthorization, cancelAuthorization, redirectExpiredAuthorization } = ctx;

  function nativeResumeTarget(authorization: NativeAuthorization, status: 'success' | 'failure') {
    const { relyingParty, sessionDataKey, ui_locales: locale = 'en' } = authorization.loginFields;
    const url = new URL(mobileWaitingPath, identityOrigin);
    url.search = new URLSearchParams({ status, sessionDataKey, relyingParty }).toString();
    // The handoff embeds the requested locale. The app parses it again when it opens this URL.
    return `${url.href}&ui_locales=${locale.replace(/[&%#]/g, encodeURIComponent)}`;
  }

  function newViewState() {
    return `${randomBytes(8).readBigInt64BE()}:${randomBytes(8).readBigInt64BE()}`;
  }

  function nativeResumeFields(sessionDataKey: string, canceled: boolean, viewState: string): [string, string][] {
    return [
      ['username', ''],
      ['tocommonauth', 'true'],
      ['cancel', canceled ? 'cancel' : ''],
      ['cancelOnSp', ''],
      ['iid', '1'],
      ['sessionDataKey', sessionDataKey],
      [nativeResumeFormId, nativeResumeFormId],
      ['iid', ''],
      ['javax.faces.ViewState', viewState],
    ];
  }

  function nativeResumePage(appOrigin: string, language: SignInLanguage, submission: [string, string][]) {
    const arabic = language === 'ar';
    const fields = joinHtml(submission.map(([name, value]) =>
      html`<input type="hidden" name="${name}" value="${value}">`), '\n');
    const response = page(arabic ? 'جارٍ إكمال تسجيل الدخول' : 'Completing sign-in',
      html`<form id="${nativeResumeFormId}" method="post" action="${commonAuthPath}">
${fields}
<noscript><button>${arabic ? 'متابعة' : 'Continue'}</button></noscript>
</form>`, appOrigin, 'standard', {
        language, documentTitle: 'UAE PASS',
        script: `document.getElementById('${nativeResumeFormId}').submit();`,
      });
    response.headers.set('Content-Type', 'text/html;charset=UTF-8');
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return response;
  }

  function mobileWaiting(_request: Request, url: URL) {
    const id = singleValue(url.searchParams, 'sessionDataKey');
    const authorization = activeAuthorization(id);
    const status = singleValue(url.searchParams, 'status');
    if (id === undefined || !authorization) {
      if (id && status && singleValue(url.searchParams, 'relyingParty')) {
        const language = signInLanguage(url.searchParams.get('ui_locales'));
        return nativeResumePage(ctx.appOrigin, language, nativeResumeFields(id, false, newViewState()));
      }
      return waitingContextError();
    }
    if (!authorization.native) return jsonError(400, 'invalid_request');
    if (authorization.retryUrl) return found(authorization.retryUrl);
    if (url.searchParams.has('status')) {
      const [locale, ...repeatedLocales] = url.searchParams.getAll('ui_locales');
      if (!authorization.appResponse || status !== authorization.appResponse.result || authorization.approved ||
          singleValue(url.searchParams, 'relyingParty') !== authorization.loginFields.relyingParty ||
          repeatedLocales.length > 0 || locale !== new URL(nativeResumeTarget(authorization, status)).searchParams.get('ui_locales')) {
        return jsonError(400, 'invalid_request');
      }
      authorization.nativeViewState ??= newViewState();
      return nativeResumePage(authorization.appOrigin, signInLanguage(locale),
        nativeResumeFields(id, status === 'failure', authorization.nativeViewState));
    }

    const appLink = new URL(`uaepass://digitalid-users-ids/signatures/${authorization.loginFields.trx}`);
    appLink.search = String(new URLSearchParams({
      successurl: nativeResumeTarget(authorization, 'success'),
      failureurl: nativeResumeTarget(authorization, 'failure'),
    }));
    const language = signInLanguage(authorization.loginFields.ui_locales);
    const arabic = language === 'ar';
    const title = arabic ? 'تسجيل الدخول بالهوية الرقمية' : 'Log in with UAE PASS';
    const context = loginContextUrl(authorization.loginFields);
    const response = page(title, html`
<p role="status">${arabic ? 'بانتظار التأكيد في تطبيق الهوية الرقمية' : 'Waiting for confirmation in the UAE PASS app'}</p>
<p><a href="${appLink.href}" data-login-context="${context}">${arabic ? 'فتح تطبيق الهوية الرقمية' : 'Open the UAE PASS app'}</a></p>
<p><a href="${nativeDecisionPath}?request=${id}">${arabic ? 'محاكاة استجابة التطبيق' : 'Simulate the app response'}</a></p>
`, authorization.appOrigin, 'standard', {
      language, connectToSelf: true, script: loginContextScript,
    });
    response.headers.set('Content-Type', 'text/html;charset=UTF-8');
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return response;
  }

  // Stands in for the UAE PASS app: GET shows the decision form, POST records it.
  async function nativeDecision(request: Request, url: URL) {
    if (request.method === 'GET') {
      const id = singleValue(url.searchParams, 'request');
      const authorization = activeAuthorization(id);
      if (id === undefined || !authorization?.native || now() >= authorization.nativeDeadline ||
          authorization.appResponse || authorization.retryUrl) {
        return jsonError(400, 'invalid_request');
      }
      return page('Simulate the UAE PASS app', html`<form method="post" action="${nativeDecisionPath}">
  <input type="hidden" name="request" value="${id}">
  ${personaPicker()}
  <div class="actions">
    <button name="decision" value="approve">Approve</button>
    <button name="decision" value="decline">Decline</button>
  </div>
</form>`, authorization.appOrigin);
    }
    if (mediaType(request) !== 'application/x-www-form-urlencoded') {
      return jsonError(415, 'invalid_request');
    }
    const form = await request.formData();
    const authorization = activeAuthorization(singleValue(form, 'request'));
    const personaKey = singleValue(form, 'persona');
    const persona = personaKey === undefined ? undefined : personas.get(personaKey);
    const decision = singleValue(form, 'decision');
    if (!authorization?.native || now() >= authorization.nativeDeadline || authorization.appResponse || authorization.retryUrl ||
        !persona || (decision !== 'approve' && decision !== 'decline')) {
      return jsonError(400, 'invalid_request');
    }
    const result = decision === 'approve' ? 'success' : 'failure';
    authorization.appResponse = { persona, result };
    return redirect(new URL(nativeResumeTarget(authorization, result)));
  }

  // POST /commonauth from the native resume form.
  function completeNativeAuthorization(form: FormData, id: string, authorization: NativeAuthorization) {
    if (!authorization.nativeViewState) return jsonError(400, 'invalid_request');
    const expected = new URLSearchParams(nativeResumeFields(id, authorization.appResponse?.result === 'failure', authorization.nativeViewState));
    if ([...form].length !== expected.size || [...new Set(expected.keys())].some((name) => {
      const values = expected.getAll(name);
      const actual = form.getAll(name);
      return actual.length !== values.length || values.some((value, index) => actual[index] !== value);
    })) return jsonError(400, 'invalid_request');

    if (authorization.retryUrl) return authorizationRedirect(authorization.retryUrl);
    if (authorization.appResponse?.result === 'failure') return cancelAuthorization(id, authorization);
    if (now() >= authorization.nativeDeadline) return redirectExpiredAuthorization(id, authorization);
    authorization.approved = true;
    return redirectApprovedAuthorization(identityOrigin, id, expiredPrefillCookie);
  }

  return { mobileWaiting, nativeDecision, completeNativeAuthorization };
}
