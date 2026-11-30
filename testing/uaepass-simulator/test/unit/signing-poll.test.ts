import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { pollScript } from '../../src/signing/advanced-poll.js';

function waitingPage(...results: (number | 'network error')[]) {
  const unavailableMessage = 'This signing request is no longer available.';
  const status = { textContent: 'Waiting for approval', dataset: { unavailableMessage } };
  const agreement = { checked: true, disabled: false, addEventListener() {} };
  const buttons = [{ disabled: false }, { disabled: false }];
  const form = {
    action: 'http://localhost/approval',
    elements: { namedItem: (name: string) => name === 'phone_agreement' ? agreement : { value: 'test' } },
    querySelector: (selector: string) => selector === '.pending-status' ? status : buttons[0],
    querySelectorAll: () => buttons,
  };
  const timers: { callback: () => Promise<void>; delay: number }[] = [];
  runInNewContext(pollScript, {
    document: { getElementById: () => form },
    URLSearchParams,
    fetch: async () => {
      const result = results.shift();
      assert.ok(result !== undefined, 'Unexpected poll request');
      if (result === 'network error') throw new TypeError('The request failed');
      return new Response(null, { status: result });
    },
    setTimeout: (callback: () => Promise<void>, delay: number) => timers.push({ callback, delay }),
  });

  return {
    status, unavailableMessage, agreement, buttons, timers,
    async poll(delay: number) {
      const timer = timers.shift();
      assert.ok(timer, 'Expected a scheduled poll');
      assert.equal(timer.delay, delay);
      await timer.callback();
    },
  };
}

for (const response of [404, 409]) {
  test(`Advanced signing stops polling when the request returns ${response}`, async () => {
    const page = waitingPage(response);
    await page.poll(150);
    assert.equal(page.status.textContent, page.unavailableMessage);
    assert.equal(page.agreement.disabled, true);
    assert.ok(page.buttons.every((button) => button.disabled));
    assert.equal(page.timers.length, 0);
  });
}

test('Advanced signing retries temporary polling failures', async () => {
  const page = waitingPage('network error', 503, 409);
  await page.poll(150);
  await page.poll(700);
  assert.equal(page.status.textContent, 'Waiting for approval');
  assert.equal(page.agreement.disabled, false);
  assert.ok(page.buttons.every((button) => !button.disabled));
  await page.poll(700);
  assert.equal(page.status.textContent, page.unavailableMessage);
  assert.equal(page.timers.length, 0);
});
