import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { html, joinHtml, noHtml, type SafeHtml, trustedHtml } from './html.js';
import { registrationStyle, style } from './styles.js';

// Shared page shell for every simulated provider page and the playground.

export const fingerprintPath = '/_simulator/fingerprint.png';
const fingerprintArtwork = new URL('../../../../../packages/flutter/assets/buttons/icon/3.0x/rounded_white_active.png', import.meta.url);
export const fingerprintMark = html`<span class="fingerprint"><img src="${fingerprintPath}" alt="" width="144" height="150"></span>`;

export async function fingerprintImage(_request: Request): Promise<Response> {
  return new Response(await readFile(fingerprintArtwork), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' },
  });
}

export function hiddenFields(fields: Record<string, string>): SafeHtml {
  return joinHtml(Object.entries(fields).map(([name, value]) =>
    html`<input type="hidden" name="${name}" value="${value}">`), '\n');
}


export type Layout = 'standard' | 'login' | 'approval' | 'signing' | 'registration';

export interface PageOptions {
  language?: string;
  documentTitle?: string;
  script?: string;
  connectToSelf?: boolean;
  includeContentSecurityPolicy?: boolean;
}

/** Renders a simulator page. `appOrigin` is where its forms may submit. */
export function page(
  title: string, content: SafeHtml, appOrigin: string, layout: Layout = 'standard',
  {
    language = 'en', documentTitle = `${title} | UAE PASS Simulator`, script, connectToSelf = false,
    includeContentSecurityPolicy = true,
  }: PageOptions = {},
): Response {
  const fingerprint = layout === 'standard' ? noHtml : fingerprintMark;
  const htmlLocale = language === 'ar' ? html`lang="ar" dir="rtl"` : html`lang="${language}"`;
  const stylesheet = layout === 'registration' ? style + registrationStyle : style;
  const document = html`<!doctype html>
<html ${htmlLocale}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${documentTitle}</title><style>${trustedHtml(stylesheet)}</style></head>
<body class="layout-${layout}"><main>
<header class="page-heading">
  <p class="page-brand">${fingerprint}<span class="brand-name">UAE PASS</span> <span class="simulator-label">${language === 'ar' ? 'محاكٍ محلي' : 'Local simulator'}</span></p>
  <h1>${title}</h1>
</header>
${content}</main>${script ? html`<script>${trustedHtml(script)}</script>` : noHtml}</body></html>`;
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  };
  if (includeContentSecurityPolicy) {
    const scriptPolicy = script ? ` script-src 'sha256-${createHash('sha256').update(script).digest('base64')}';` : '';
    const connectPolicy = connectToSelf ? " connect-src 'self';" : '';
    headers['Content-Security-Policy'] = `default-src 'none';${scriptPolicy}${connectPolicy} img-src 'self'; style-src 'unsafe-inline'; form-action 'self' ${appOrigin}; frame-ancestors 'none'; base-uri 'none'`;
  }
  return new Response(document.toString(), { headers });
}
