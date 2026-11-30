import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { hasPdfCrossReference, pdfKey, simulatedPdf } from '../../src/shared/pdf.js';

const latin1 = (text: string) => Buffer.from(text, 'latin1');

test('generated PDFs have a cross-reference table that startxref points to', () => {
  const pdf = simulatedPdf('sample', 'p1');
  assert.ok(hasPdfCrossReference(pdf));
  const text = pdf.toString('latin1');
  const offset = Number(/startxref\n(\d+)/.exec(text)?.[1]);
  assert.equal(text.slice(offset, offset + 4), 'xref');
});

test('a signature placeholder adds an empty signature field', () => {
  const text = simulatedPdf('canceled', 'p1', { signaturePlaceholder: 'Sign1' }).toString('latin1');
  assert.match(text, /\/FT \/Sig/);
  assert.match(text, /\/ByteRange \[0 0 0 0\]/);
  assert.match(text, /\/T <feff005300690067006e0031>/);
  assert.doesNotMatch(simulatedPdf('signed', 'p1').toString('latin1'), /\/Sig/);
});

test('accepts a PDF without the final %%EOF when startxref is valid', () => {
  const text = simulatedPdf('sample', 'p1').toString('latin1');
  assert.ok(hasPdfCrossReference(latin1(text.replace(/%%EOF\n$/, ''))));
});

test('accepts a cross-reference stream', () => {
  const head = '%PDF-1.5\n';
  const pdf = `${head}1 0 obj\n<< /Type /XRef /Size 1 >>\nstream\nxx\nendstream\nendobj\nstartxref\n${head.length}\n%%EOF\n`;
  assert.ok(hasPdfCrossReference(latin1(pdf)));
  assert.equal(hasPdfCrossReference(latin1(pdf.replace('/XRef', '/Catalog'))), false);
});

test('rejects files that are not PDFs or whose startxref is missing or wrong', () => {
  const text = simulatedPdf('sample', 'p1').toString('latin1');
  const offset = /startxref\n(\d+)/.exec(text)?.[1];
  assert.ok(offset);
  for (const [name, broken] of [
    ['no header', text.replace('%PDF-', '%PDX-')],
    ['no startxref', text.replace('startxref', 'startxrex')],
    ['offset zero', text.replace(`startxref\n${offset}`, 'startxref\n0')],
    ['offset past startxref', text.replace(`startxref\n${offset}`, `startxref\n${text.length}`)],
    ['offset not at xref', text.replace(`startxref\n${offset}`, `startxref\n${Number(offset) - 3}`)],
    ['not a number', text.replace(`startxref\n${offset}`, 'startxref\nabc')],
  ] as const) assert.equal(hasPdfCrossReference(latin1(broken)), false, name);
});

test('pdfKey identifies a PDF by its bytes', () => {
  const pdf = simulatedPdf('signed', 'p1');
  assert.equal(pdfKey(pdf), pdfKey(Buffer.from(pdf)));
  assert.notEqual(pdfKey(pdf), pdfKey(simulatedPdf('signed', 'p2')));
  assert.match(pdfKey(pdf), /^[0-9a-f]{64}$/);
});
