import { Buffer } from 'node:buffer';
import { appendFileSync } from 'node:fs';
import { register } from 'node:module';
import { join } from 'node:path';

// Loaded with --import into each test process. Appends one JSON line per exchange to
// a file named after the process, in the directory TRAFFIC_DIR names.

declare global {
  var recordSimulatorTraffic: (instance: number, request: Request, response: Response) => Promise<void>;
}

const directory = process.env['TRAFFIC_DIR'];
if (!directory) throw new Error('Set TRAFFIC_DIR to record simulator traffic.');
const output = join(directory, `${process.pid}.jsonl`);
register('./hooks.js', import.meta.url);

const latin1 = async (message: Request | Response) => Buffer.from(await message.arrayBuffer()).toString('latin1');

globalThis.recordSimulatorTraffic = async (instance, request, response) => {
  const record = {
    instance,
    request: { method: request.method, url: request.url, headers: [...request.headers], body: await latin1(request) },
    response: {
      status: response.status, headers: [...response.headers], cookies: response.headers.getSetCookie(), body: await latin1(response),
    },
  };
  appendFileSync(output, JSON.stringify(record) + '\n');
};
