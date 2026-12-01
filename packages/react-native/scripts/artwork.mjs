import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const shared = fileURLToPath(new URL('../../../shared/button-artwork/', import.meta.url));
const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'vector-assets');
await mkdir(output, { recursive: true });

// A concurrent pack or build should always see a complete file.
async function publish(target, content) {
  const scratch = target + '.' + process.pid + '.tmp';
  await writeFile(scratch, content);
  await rename(scratch, target);
}

await publish(
  join(output, 'button-vectors.json'),
  await readFile(join(shared, 'generated/native/button-vectors.json')),
);
await publish(
  join(output, 'provenance.json'),
  await readFile(join(shared, 'generated/manifest.json')),
);

const { labels } = JSON.parse(await readFile(join(shared, 'manifest.json'), 'utf8'));
const buttonLabels = Object.fromEntries(
  Object.entries(labels).map(([key, value]) => [
    key.replace(/_(.)/g, (_, letter) => letter.toUpperCase()),
    value,
  ]),
);
await publish(
  join(root, 'src/buttonLabels.generated.ts'),
  '// Generated from shared/button-artwork/manifest.json.\n' +
    'export const buttonLabels = ' +
    JSON.stringify(buttonLabels, null, 2) +
    ' as const;\n',
);

// Checkouts built before the vector migration may still have Metro's generated
// PNG imports. TypeScript and npm otherwise pick these up on an incremental build.
for (const filename of [
  'src/artwork.generated.ts',
  'dist/artwork.generated.js',
  'dist/artwork.generated.d.ts',
]) {
  await rm(new URL('../' + filename, import.meta.url), { force: true });
}
