import {
  browserConfirmation, browserFirstPollDelayMs, browserPollIntervalMs, browserResumeForm, browserTimeoutFlag,
  rememberedUsernameCookie, rememberedUsernameMaxAge, rememberMeField,
} from '../protocol/auth.js';

// Inline scripts for the simulated sign-in pages. Each page's CSP allows its script by hash.

const ajaxRequestHeaders = `{ Accept: '*/*', 'X-Requested-With': 'XMLHttpRequest' }`;

export const loginContextScript = `
const context = new URL(document.querySelector('[data-login-context]').dataset.loginContext, location.href);
context.searchParams.set('_', String(Date.now()));
fetch(context, { headers: ${ajaxRequestHeaders} }).catch(() => {});`;
export const browserLoginScript = `${loginContextScript}
const form = document.querySelector('form[data-login-context]');
form.addEventListener('submit', () => {
  const remember = form.elements.namedItem('${rememberMeField}').checked;
  const username = remember ? form.elements.namedItem('username').value : '';
  const maxAge = username ? ${rememberedUsernameMaxAge} : 0;
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = '${rememberedUsernameCookie}=' + encodeURIComponent(username) +
    '; Path=/; SameSite=Strict; Max-Age=' + maxAge + secure;
});`;

export const browserPollingScript = `
const form = document.getElementById('${browserResumeForm}');
const contextUrl = new URL(form.dataset.context, window.location.href);
const statusUrl = new URL(form.dataset.status, window.location.href);
let submitting = false;
document.getElementById('browser-cancel').addEventListener('submit', () => { submitting = true; });
form.addEventListener('submit', async event => {
  const button = event.submitter;
  if (button?.name !== 'decision') {
    submitting = true;
    return;
  }
  event.preventDefault();
  if (submitting || button.disabled) return;
  const body = new URLSearchParams(new FormData(form, button));
  const controls = form.querySelectorAll('.phone-controls button');
  for (const control of controls) control.disabled = true;
  try {
    const response = await fetch(button.formAction, { method: 'POST', body, headers: ${ajaxRequestHeaders} });
    if (response.status === 204) return;
  } catch {}
  for (const control of controls) control.disabled = false;
});
function request(url) {
  url.searchParams.set('_', String(Date.now()));
  return fetch(url, { headers: ${ajaxRequestHeaders} }).then(response => response.ok ? response.json() : null);
}
async function poll(timingOut = false) {
  if (submitting) return;
  let status;
  try {
    status = await request(statusUrl);
  } catch {}
  if (submitting) return;
  const decided = status?.code === '0' &&
    ['${browserConfirmation.approve}', '${browserConfirmation.decline}'].includes(status.isConfirmed);
  if (decided || timingOut) {
    if (!decided) form.elements.namedItem('cancelOnWeb').value = '${browserTimeoutFlag}';
    submitting = true;
    form.submit();
    return;
  }
  setTimeout(poll, ${browserPollIntervalMs});
}
setTimeout(poll, ${browserFirstPollDelayMs});
setTimeout(() => poll(true), Number(form.dataset.timeout));
request(contextUrl).catch(() => {});`;
