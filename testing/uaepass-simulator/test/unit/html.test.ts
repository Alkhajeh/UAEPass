import assert from 'node:assert/strict';
import { test } from 'node:test';
import { html, joinHtml, noHtml, SafeHtml, trustedHtml } from '../../src/ui/html.js';

test('escapes inserted strings and numbers', () => {
  const value = `<script>alert("x")</script> & 'y'`;
  assert.equal(String(html`<p title="${value}">${value}</p>`),
    '<p title="&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;">' +
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;</p>');
  assert.equal(String(html`<span data-n="${42}">${0}</span>`), '<span data-n="42">0</span>');
});

test('inserts nested fragments without escaping them again', () => {
  const inner = html`<b>${'a & b'}</b>`;
  assert.equal(String(html`<p>${inner}</p>`), '<p><b>a &amp; b</b></p>');
  assert.ok(inner instanceof SafeHtml);
});

test('leaves the template text itself unchanged', () => {
  assert.equal(String(html`<a href="/x?a=1&b=2">Link</a>`), '<a href="/x?a=1&b=2">Link</a>');
  assert.equal(String(html``), '');
});

test('joins fragments and inserts trusted markup as is', () => {
  const items = ['<a>', 'b'].map((item) => html`<li>${item}</li>`);
  assert.equal(String(joinHtml(items, '\n')), '<li>&lt;a&gt;</li>\n<li>b</li>');
  assert.equal(String(html`<style>${trustedHtml('a > b { color: red }')}</style>`), '<style>a > b { color: red }</style>');
  assert.equal(String(html`<p>${noHtml}</p>`), '<p></p>');
});
