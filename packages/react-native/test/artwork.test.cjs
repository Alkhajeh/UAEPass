const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const flutter = path.resolve(root, '../flutter');
const manifest = JSON.parse(fs.readFileSync(path.join(flutter, 'assets/button-artwork.json')));
test('all 468 artwork combinations resolve to the official density family', () => {
  const generated = fs.readFileSync(path.join(root, 'src/artwork.generated.ts'), 'utf8');
  const labels = [
    'icon',
    ...['sign_in', 'login', 'register_account', 'sign_up', 'authorize', 'sign'].flatMap((k) => [
      k + '/en',
      k + '/ar',
    ]),
  ];
  let count = 0;
  for (const label of labels)
    for (const shape of ['rounded', 'fully_rounded', 'square_corners'])
      for (const style of ['white', 'white_outline', 'black'])
        for (const state of ['active', 'focused', 'pressed', 'disabled']) {
          const key = label + '/' + [shape, style, state].join('_'),
            entry = manifest.buttons[key];
          const family = entry.asset.slice('assets/buttons/'.length, -4),
            name = family.replaceAll('/', '_');
          assert.ok(
            generated.includes(JSON.stringify(key) + ': require("../assets/' + name + '.png")'),
            key,
          );
          for (const density of Object.keys(manifest.buttons[family].sources)) {
            const original = path.join(
              flutter,
              path.dirname(entry.asset),
              ['2x', '3x'].includes(density) ? density[0] + '.0x' : '',
              path.basename(entry.asset),
            );
            const copy = path.join(
              root,
              'assets',
              name + (density === '1x' ? '' : '@' + density) + '.png',
            );
            assert.ok(fs.readFileSync(original).equals(fs.readFileSync(copy)), key + ' ' + density);
          }
          count++;
        }
  assert.equal(count, 468);
});
