import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { UaePassClient, UaePassSigningClient } from '../src/client';
import { UaePassSignInButton, UaePassSignDocumentButton } from '../src/buttons';
import { isInstalled } from '../src/handoff';
import { attach, type Session } from '../src/session';
jest.mock('react-native-url-polyfill', () => ({ URL: global.URL }));
jest.mock('../src/specs/NativeUaePassMobile', () => ({
  randomState: () => jest.requireActual('node:crypto').randomBytes(32).toString('hex'),
}));
jest.mock('../src/handoff', () => ({ isInstalled: jest.fn(async () => true) }));
const config = {
  environment: 'staging',
  clientId: 'demo',
  redirectUri: 'https://demo.test/cb',
  callbackScheme: 'demo',
} as const;
const client = new UaePassClient(config);
const signing = new UaePassSigningClient('staging');
const input = {
  approvalUri: 'https://stg-id.uaepass.ae/trustedx-resources/esignsp/v2/ui?signerProcessId=fixture',
  finishCallbackUri: 'https://demo.test/finish',
  callbackScheme: 'demo',
};
let active: Session | null;
let detach: () => void;
beforeEach(() => {
  active = null;
  detach = attach((next) => {
    active = next;
  });
});
afterEach(() => detach());
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
function finishGrant() {
  const s = active!;
  s.end(s.onRedirect(new URL(config.redirectUri + '?code=synthetic&state=' + s.state)));
}
test('sign-in exchanges once and holds the busy guard while the host establishes a session', async () => {
  let done!: () => void;
  const barrier = new Promise<void>((resolve) => {
    done = resolve;
  });
  const exchange = jest.fn(async () => {
    await barrier;
    return { type: 'success', value: 7 } as const;
  });
  const operation = client.signIn({ exchangeCode: exchange });
  await flush();
  const old = active!;
  finishGrant();
  old.end(null);
  await flush();
  expect(await client.authorize()).toEqual({ type: 'failure', reason: 'alreadyInProgress' });
  done();
  expect(await operation).toEqual({ type: 'success', value: 7 });
  expect(exchange).toHaveBeenCalledTimes(1);
});
test('aborting, stale callbacks and unmount release only the owning attempt', async () => {
  const controller = new AbortController(),
    first = client.authorize({ signal: controller.signal });
  await flush();
  const stale = active!;
  controller.abort();
  expect(await first).toEqual({ type: 'cancelled' });
  const next = client.authorize();
  await flush();
  stale.end(false);
  expect(active).toBeTruthy();
  detach();
  expect(await next).toEqual({ type: 'cancelled' });
});
test('a provider unmounted during app detection cannot open a browser on a replacement provider', async () => {
  let installed!: (value: boolean) => void;
  jest.mocked(isInstalled).mockReturnValueOnce(new Promise((resolve) => (installed = resolve)));
  const operation = client.authorize();
  detach();
  detach = attach((next) => {
    active = next;
  });
  installed(true);
  expect(await operation).toEqual({ type: 'cancelled' });
  expect(active).toBeNull();
});
test('logout and signing use their own registered return and signing job', async () => {
  for (const [suffix, value] of [
    ['', true],
    ['?code=bad', false],
    ['?error=bad', false],
  ] as const) {
    const pending = client.logout();
    await flush();
    active!.end(active!.onRedirect(new URL(config.redirectUri + suffix)));
    expect(await pending).toBe(value);
  }
  const signingAttempt = signing.openApproval(input);
  await flush();
  active!.end(active!.onRedirect(new URL(input.finishCallbackUri + '?signer_process_id=another')));
  await expect(signingAttempt).rejects.toMatchObject({ reason: 'launchFailed' });
  const dismiss = signing.openApproval(input);
  await flush();
  active!.end(null);
  await expect(dismiss).resolves.toBeUndefined();
});
test('sign-in button stays disabled through asynchronous onResult, then restores its localized action', async () => {
  let done!: () => void;
  const onResult = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        done = resolve;
      }),
  );
  await render(<UaePassSignInButton client={client} onResult={onResult} locale="ar" />);
  const button = () => screen.getByRole('button', { name: 'تسجيل الدخول بالهوية الرقمية' });
  await fireEvent.press(button());
  await act(async () => {
    finishGrant();
    await flush();
  });
  expect(button().props.accessibilityState.disabled).toBe(true);
  expect(onResult).toHaveBeenCalledTimes(1);
  await act(async () => {
    done();
    await flush();
  });
  expect(button().props.accessibilityState.disabled).toBe(false);
});
test('compact height switches sign-in artwork to a logo while keeping its accessible label', async () => {
  await render(<UaePassSignInButton client={client} onResult={() => {}} locale="en" />);
  const container = screen.root!;
  await act(async () =>
    container.props.onLayout({ nativeEvent: { layout: { height: 35, width: 220 } } }),
  );
  expect(
    StyleSheet.flatten(container.queryAll((node) => node.type.includes('Image'))[0].props.style),
  ).toMatchObject({
    width: 35,
    height: 35,
  });
  expect(screen.getByRole('button', { name: 'Sign in with UAE PASS' })).toBeTruthy();
});
test('signing button invokes the host action and exposes its localized disabled state', async () => {
  const onPress = jest.fn();
  const view = await render(<UaePassSignDocumentButton locale="en" onPress={onPress} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Sign with UAE PASS' }));
  expect(onPress).toHaveBeenCalledTimes(1);
  await view.rerender(<UaePassSignDocumentButton locale="ar" />);
  expect(
    screen.getByRole('button', { name: 'وقع بالهوية الرقمية' }).props.accessibilityState.disabled,
  ).toBe(true);
});
