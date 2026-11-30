import type { LoadHook } from 'node:module';

// Wraps the compiled simulator entry so every handled request and response is recorded.
// The recorder is installed by preload.ts.

const entry = /\/dist\/src\/index\.js$/;
const declaration = 'export function createUaePassSimulator(';

export const load: LoadHook = async (url, context, nextLoad) => {
  const result = await nextLoad(url, context);
  if (!entry.test(url)) return result;
  const source = String(result.source);
  if (!source.includes(declaration)) throw new Error('Traffic recording could not find createUaePassSimulator.');
  return {
    ...result,
    shortCircuit: true,
    source: source.replace(declaration, 'function recordedUaePassSimulator(') + `
let recordedInstances = 0;
export function createUaePassSimulator(options) {
  const simulator = recordedUaePassSimulator(options);
  const instance = ++recordedInstances;
  const handle = simulator.handle;
  simulator.handle = async (request) => {
    const copy = request.clone();
    const response = await handle(request);
    await globalThis.recordSimulatorTraffic(instance, copy, response.clone());
    return response;
  };
  return simulator;
}`,
  };
};
