import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeRecordings } from './normalize.js';

// Records every request and response the simulator handles during the test suite, then
// saves it as a baseline or compares it with the saved one. Use it to check that a
// refactor leaves the simulator's wire behavior unchanged.
//
//   npm run traffic:record    save .traffic/baseline.txt
//   npm run traffic:compare   rerun and report any exchange that changed

const usage = 'Usage: node dist/tools/traffic/run.js <record|compare>';
const mode = process.argv[2];
if (mode !== 'record' && mode !== 'compare') {
  console.error(usage);
  process.exit(1);
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const baselinePath = join(packageRoot, '.traffic', 'baseline.txt');
const preload = join(packageRoot, 'dist', 'tools', 'traffic', 'preload.js');

if (mode === 'compare' && !existsSync(baselinePath)) {
  console.error('No baseline yet. Run npm run traffic:record before making changes.');
  process.exit(1);
}

const recordings = mkdtempSync(join(tmpdir(), 'uaepass-simulator-traffic-'));
try {
  const run = spawnSync(process.execPath, ['--import', preload, '--test', 'dist/test/**/*.test.js'], {
    cwd: packageRoot,
    env: { ...process.env, TRAFFIC_DIR: recordings },
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    if (run.stdout) process.stderr.write(run.stdout);
    if (run.signal) throw new Error(`The test suite was interrupted by ${run.signal}.`);
    throw new Error('The test suite failed, so the recording is incomplete. Fix the tests first.');
  }

  const { text, instances, exchanges } = normalizeRecordings(recordings);
  console.log(`Recorded ${exchanges} exchanges from ${instances} simulator instances.`);

  if (mode === 'record') {
    mkdirSync(dirname(baselinePath), { recursive: true });
    writeFileSync(baselinePath, text);
    console.log(`Saved ${baselinePath}.`);
  } else {
    const baseline = readFileSync(baselinePath, 'utf8');
    if (baseline === text) {
      console.log('Identical to the baseline.');
    } else {
      const latestPath = join(dirname(baselinePath), 'latest.txt');
      writeFileSync(latestPath, text);
      const before = baseline.split('\n');
      const after = text.split('\n');
      const changed = before.findIndex((line, index) => line !== after[index]);
      const line = changed === -1 ? before.length + 1 : changed + 1;
      console.error(`Differs from the baseline, first at line ${line}. Compare ${baselinePath} with ${latestPath}.`);
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  rmSync(recordings, { recursive: true, force: true });
}
