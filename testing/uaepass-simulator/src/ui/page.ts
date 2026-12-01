import { readFile } from 'node:fs/promises';
import { html, joinHtml, noHtml, type SafeHtml, trustedHtml } from './html.js';
import { registrationStyle, style } from './styles.js';

// Shared page shell for every simulated provider page and the playground.

export const fingerprintPath = '/_simulator/fingerprint.png';
const fingerprintArtwork = new URL('../../../../../shared/button-artwork/references/png/icon/rounded_white_active@3x.png', import.meta.url);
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
}

export function page(
  title: string, content: SafeHtml, layout: Layout = 'standard',
  { language = 'en', documentTitle = `${title} | UAE PASS Simulator`, script }: PageOptions = {},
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
  return new Response(document.toString(), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
