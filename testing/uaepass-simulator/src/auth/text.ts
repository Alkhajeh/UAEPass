import { unregisteredAccount } from '../protocol/auth.js';
import { html, joinHtml, noHtml, type SafeHtml } from '../ui/html.js';
import { personas } from '../personas.js';

export type SignInLanguage = 'en' | 'ar';

// English and Arabic copy for the simulated sign-in pages.

export const signInNotices = new Set(['canceled', 'failed']);
export const browserSignInText = {
  en: {
    loginTitle: 'Login to UAE PASS', remember: 'Remember me', loginValue: 'Login',
    unregistered: 'Unregistered account', wrongIdentifier: 'Wrong identifier, Please check the examples and try again',
    approvalTitle: 'Approve Login Request', requestFrom: 'Login request for',
    instructions: 'Respond to the login request on the simulated phone', waiting: 'Waiting for approval',
    phoneTitle: 'Login request', cancel: 'Cancel Request',
    notices: { canceled: 'Sign-in was canceled.', failed: 'Sign-in could not be completed.' },
  },
  ar: {
    loginTitle: 'تسجيل الدخول بالهوية الرقمية', remember: 'تذكرني', loginValue: 'تسجيل الدخول',
    unregistered: 'حساب غير مسجل', wrongIdentifier: 'معرف خاطئ ، يرجى التأكد من الأمثلة والمحاولة مرة أخرى',
    approvalTitle: 'الموافقة على طلب تسجيل الدخول', requestFrom: 'طلب تسجيل الدخول لحساب',
    instructions: 'استجب لطلب تسجيل الدخول على الهاتف المحاكى', waiting: 'بانتظار الموافقة',
    phoneTitle: 'طلب تسجيل الدخول', cancel: 'إلغاء الطلب',
    notices: { canceled: 'تم إلغاء تسجيل الدخول.', failed: 'تعذّر إكمال تسجيل الدخول.' },
  },
};

export function signInLanguage(locale: string | null | undefined): SignInLanguage {
  return /^[ \t\r\n]*ar[ \t\r\n]*$/.test(locale ?? '') ? 'ar' : 'en';
}

export function personaPicker(name = 'persona', selected?: string, language: SignInLanguage = 'en'): SafeHtml {
  const selectedMark = (value: string) => value === selected ? html` selected` : noHtml;
  const options = joinHtml([...personas].map(([key, { label }]) =>
    html`<option value="${key}"${selectedMark(key)}>${label}</option>`));
  const arabic = language === 'ar';
  const unregisteredOption = name === 'username'
    ? html`<option value="${unregisteredAccount}"${selectedMark(unregisteredAccount)}>${browserSignInText[language].unregistered}</option>` : noHtml;
  return html`<label for="persona">${arabic ? 'حساب اختباري' : 'Test account'}</label>
  <select id="persona" name="${name}" required><option value="">${arabic ? 'اختر حسابًا' : 'Select an account'}</option>${options}${unregisteredOption}</select>`;
}
