import type { Result } from './protocol';
export function signInMessage(
  result: Result<unknown>,
  locale: string,
  serviceProviderName: string,
): string | null {
  const ar = locale.split(/[-_]/)[0].toLowerCase() === 'ar';
  if (result.type === 'success') return null;
  if (result.type === 'cancelled')
    return ar ? 'قام المستخدم بإلغاء تسجيل الدخول' : 'User cancelled the login';
  switch (result.reason) {
    case 'ineligibleAccount':
      return ar
        ? 'أنت غير مؤهل للوصول إلى هذه الخدمة. إما أن حسابك لم تتم ترقيته أو لديك حساب زائر. يرجى الاتصال بـ ' +
            serviceProviderName +
            ' لتتمكن من الوصول إلى الخدمة.'
        : 'You are not eligible to access this service. Your account is either not upgraded or you have a visitor account. Please contact ' +
            serviceProviderName +
            ' to access the services.';
    case 'registeredUsersOnly':
      return ar
        ? 'هذه الخدمة مخصصة فقط للمستخدمين المسجلين، يرجى التواصل مع ' +
            serviceProviderName +
            ' لتتمكن من الوصول إلى الخدمات'
        : 'This service is only for registered users, please contact ' +
            serviceProviderName +
            ' in order to access the services';
    case 'uaeNationalsOnly':
      return ar
        ? 'هذه الخدمة متاحة فقط لمواطني دولة الإمارات العربية المتحدة.'
        : 'This service is only accessible to UAE Nationals';
    default:
      return ar
        ? 'حدث خطأ ما أثناء تسجيل الدخول، يرجى المحاولة مرة أخرى لاحقًا!'
        : 'Something went wrong during the login, please try again later!';
  }
}
