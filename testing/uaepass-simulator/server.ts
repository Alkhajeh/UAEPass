import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultPort, startStandalone } from './src/standalone.js';

export { startStandalone };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: {
      port: { type: 'string' }, config: { type: 'string' }, 'qualified-approval': { type: 'string' },
    } });
    if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new RangeError('Choose a valid port.');
    const registration = values.config === undefined ? undefined :
      JSON.parse(await readFile(values.config, 'utf8'));
    const { origin, close } = await startStandalone({
      port: values.port === undefined ? defaultPort : Number(values.port), registration,
      qualifiedApprovalOutcome: values['qualified-approval'],
    });
    console.log(`UAE PASS Simulator is running at ${origin}.`);
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    const message = code === 'EADDRINUSE' ? 'The simulator port is in use. Choose another with --port.'
      : error instanceof SyntaxError ? 'The client registration must be valid JSON.'
        : typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS') ? 'Usage: npm start -- [--port <port>] [--config <registration.json>] [--qualified-approval <approve|reject-once>]'
          : error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}
