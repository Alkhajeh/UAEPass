const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createHash } = require('node:crypto');
const { buttonArtwork, buttonLabel } = require('../dist/buttonArtwork');

const shared = resolve(__dirname, '../../../shared/button-artwork');
const assets = resolve(__dirname, '../vector-assets');
const sourceBytes = readFileSync(resolve(shared, 'manifest.json'));
const source = JSON.parse(sourceBytes);
const catalogBytes = readFileSync(resolve(assets, 'button-vectors.json'));
const catalog = JSON.parse(catalogBytes);
const camel = (value) => value.replace(/_(.)/g, (_, c) => c.toUpperCase());

test('the package copies the shared native catalog and its provenance exactly', () => {
  const provenance = readFileSync(resolve(assets, 'provenance.json'));
  assert.deepEqual(provenance, readFileSync(resolve(shared, 'generated/manifest.json')));
  assert.deepEqual(
    catalogBytes,
    readFileSync(resolve(shared, 'generated/native/button-vectors.json')),
  );
  const { catalogSha256, manifestSha256 } = JSON.parse(provenance);
  assert.equal(createHash('sha256').update(catalogBytes).digest('hex'), catalogSha256);
  assert.equal(createHash('sha256').update(sourceBytes).digest('hex'), manifestSha256);
});

test('every button draws the canonical official artwork with its shared label and layout', () => {
  assert.equal(Object.keys(catalog.variants).length, 468);
  assert.equal(catalog.drawings.length, 384);
  assert.deepEqual(Object.keys(catalog.variants).sort(), Object.keys(source.variants).sort());
  for (const [key, canonical] of Object.entries(source.variants)) {
    const [, action, language, shape, style, state] = key.match(
      /^(\w+)\/(?:(ar|en)\/)?(fully_rounded|rounded|square_corners)_(white_outline|white|black)_(\w+)$/,
    );
    const index = catalog.variants[key];
    assert.ok(Number.isInteger(index), key);
    assert.equal(index, catalog.variants[canonical], key);
    const content = action === 'icon' ? 'logoOnly' : camel(action);
    const [width, height, parts] = catalog.drawings[index];
    for (const locale of language ? [language] : ['en', 'ar']) {
      const xml = buttonArtwork(content, locale, camel(shape), camel(style), state);
      assert.equal(xml, parts.map((p) => catalog.fragments[p]).join(''));
      assert.ok(xml.includes(`viewBox="0 0 ${width} ${height}"`), key);
      assert.match(xml, /<path /);
      assert.deepEqual(
        buttonLabel(content, locale),
        source.labels[action === 'icon' ? 'sign_in' : action][locale],
      );
    }
  }
});
