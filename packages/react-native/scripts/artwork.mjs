import { Buffer } from 'node:buffer';
import { readFile, writeFile, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const flutter = join(root, '../flutter');
const manifest = JSON.parse(await readFile(join(flutter, 'assets/button-artwork.json'), 'utf8'));
const output = join(root, 'assets');
const scratch = join(root, '.build', 'artwork-' + process.pid + '.tmp');
await mkdir(dirname(scratch), { recursive: true });
const files = new Set(['provenance.json']);

// Tests and npm pack can build the same checkout concurrently. Publish complete
// files in place so Metro and npm always see the current artwork.
async function publish(path, bytes) {
  try {
    if ((await readFile(path)).equals(bytes)) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await writeFile(scratch, bytes);
  await rename(scratch, path);
}
await mkdir(output, { recursive: true });
const imports = [],
  seen = new Set();
for (const [variant, entry] of Object.entries(manifest.buttons)) {
  const name = entry.asset
    .replace(/^assets\/buttons\//, '')
    .replace(/\.png$/, '')
    .replaceAll('/', '_');
  if (!seen.has(name)) {
    seen.add(name);
    const canonical = manifest.buttons[entry.asset.slice('assets/buttons/'.length, -4)];
    for (const scale of Object.keys(canonical.sources)) {
      const original = join(
        flutter,
        dirname(entry.asset),
        ['2x', '3x'].includes(scale) ? scale.replace('x', '.0x') : '',
        basename(entry.asset),
      );
      const density = scale === '1x' ? '' : '@' + scale;
      const filename = name + density + '.png';
      files.add(filename);
      await publish(join(output, filename), await readFile(original));
    }
  }
  imports.push('  ' + JSON.stringify(variant) + ': require("../assets/' + name + '.png"),');
}
await publish(
  join(root, 'src/artwork.generated.ts'),
  Buffer.from('export const artwork: Record<string,number> = {\n' + imports.join('\n') + '\n};\n'),
);
await publish(
  join(output, 'provenance.json'),
  await readFile(join(flutter, 'assets/button-artwork.json')),
);
for (const filename of await readdir(output)) {
  if (filename.endsWith('.png') && !files.has(filename))
    await rm(join(output, filename), { force: true });
}
