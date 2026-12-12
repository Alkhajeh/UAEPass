import { html, noHtml, type SafeHtml } from './html.js';
import { fingerprintMark } from './page.js';

/** The simulated UAE PASS phone that stands in for the user's device approval. */
export interface PhoneOptions {
  formAction?: string;
  face?: boolean;
  requireAgreement?: boolean;
  language?: string;
}

export function simulatedPhone(title: string, description: string, approveValue = 'approve', {
  formAction, face, requireAgreement, language = 'en',
}: PhoneOptions = {}): SafeHtml {
  const arabic = language === 'ar';
  const action = formAction ? html` formaction="${formAction}"` : noHtml;
  const agreement = requireAgreement
    ? html`<label class="agreement phone-agreement"><input type="checkbox" name="phone_agreement" value="accepted" required> ${arabic ? 'أوافق على التوقيع' : 'I agree to sign'}</label>`
    : noHtml;
  return html`<section class="phone-controls" aria-labelledby="phone-heading">
  <h2 id="phone-heading">${arabic ? 'هاتف محاكى' : 'Simulated phone'}</h2>
  <div class="phone-frame">
    <div class="phone-screen">
      <p class="page-brand">${fingerprintMark} UAE PASS</p>
      <div class="phone-notification">
        <h3>${title}</h3>
        <p><bdi>${description}</bdi></p>
        ${agreement}
        <div class="actions">
          <button name="decision" value="${approveValue}"${action}>${arabic ? 'موافقة' : 'Approve'}</button>
          ${face ? html`<button class="secondary" name="decision" value="fail">${arabic ? 'فشل' : 'Fail'}</button>
          <button class="secondary" name="decision" value="cancel">${arabic ? 'إلغاء' : 'Cancel'}</button>`
            : html`<button class="secondary" name="decision" value="decline"${action} formnovalidate>${arabic ? 'رفض' : 'Decline'}</button>`}
        </div>
      </div>
    </div>
  </div>
</section>`;
}
