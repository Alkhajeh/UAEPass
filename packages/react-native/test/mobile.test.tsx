import React from 'react';
import * as artwork from '../src/buttonArtwork';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { UaePassClient, UaePassSigningClient } from '../src/client';
import {
  UaePassButtonArtwork,
  UaePassSignInButton,
  UaePassSignDocumentButton,
} from '../src/buttons';
import { isInstalled } from '../src/handoff';
import { attach, type Session } from '../src/session';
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
afterEach(() => {
  detach();
  jest.restoreAllMocks();
});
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
test.each(['https:example.test/cb', 'https:///example.test/cb', ' https://example.test/cb'])(
  'rejects a redirect the mobile URL parser would silently repair: %s',
  (redirectUri) => {
    expect(() => new UaePassClient({ ...config, redirectUri })).toThrow(TypeError);
  },
);
test('a failed backend exchange returns a safe failure and never replays the grant', async () => {
  const exchangeCode = jest.fn(async () => {
    throw new Error('synthetic network failure');
  });
  const operation = client.signIn({ exchangeCode });
  await flush();
  finishGrant();
  expect(await operation).toEqual({ type: 'failure', reason: 'exchangeFailed' });
  const retry = client.authorize();
  await flush();
  active!.end(null);
  expect(await retry).toEqual({ type: 'cancelled' });
  expect(exchangeCode).toHaveBeenCalledTimes(1);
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
  await render(
    <UaePassSignInButton client={client} onResult={onResult} locale="ar" testID="sign-in" />,
  );
  const button = () => screen.getByRole('button', { name: 'تسجيل الدخول بالهوية الرقمية' });
  expect(screen.getByTestId('sign-in')).toBe(button());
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
  const svg = container.queryAll((node) => node.type.includes('SvgView'))[0];
  expect(svg.parent?.props.style).toMatchObject({ width: 35, height: 35 });
  expect(screen.getByRole('button', { name: 'Sign in with UAE PASS' })).toBeTruthy();
});
test('the static preview exposes the localized artwork at its logical dimensions', async () => {
  const view = await render(
    <UaePassButtonArtwork
      content="authorize"
      locale="ar-AE"
      shape="fullyRounded"
      variant="black"
      state="focused"
    />,
  );
  const preview = screen.getByRole('image', { name: 'طلب المشاركة عبر الهوية الرقمية' });
  expect(preview.props.style).toMatchObject({ width: 323.75, height: 50 });
  await view.rerender(<UaePassButtonArtwork content="logoOnly" locale="en" state="disabled" />);
  expect(screen.getByRole('image', { name: 'Sign in with UAE PASS' }).props.style).toMatchObject({
    width: 50,
    height: 50,
  });
});
test('focus and disable select the official states on the interactive signing button', async () => {
  const draw = jest.spyOn(artwork, 'buttonArtwork');
  const view = await render(<UaePassSignDocumentButton locale="ar" onPress={() => {}} />);
  expect(draw).toHaveBeenLastCalledWith('sign', 'ar', 'rounded', 'whiteOutline', 'active');
  const button = screen.getByRole('button', { name: 'وقع بالهوية الرقمية' });
  await fireEvent(button, 'focus');
  expect(draw).toHaveBeenLastCalledWith('sign', 'ar', 'rounded', 'whiteOutline', 'focused');
  await view.rerender(<UaePassSignDocumentButton locale="ar" variant="black" />);
  expect(draw).toHaveBeenLastCalledWith('sign', 'ar', 'rounded', 'black', 'disabled');
});
test('signing button invokes the host action and exposes its localized disabled state', async () => {
  const onPress = jest.fn();
  const view = await render(
    <UaePassSignDocumentButton locale="en" onPress={onPress} testID="sign" />,
  );
  expect(screen.getByTestId('sign')).toBe(
    screen.getByRole('button', { name: 'Sign with UAE PASS' }),
  );
  await fireEvent.press(screen.getByTestId('sign'));
  expect(onPress).toHaveBeenCalledTimes(1);
  await view.rerender(<UaePassSignDocumentButton locale="ar" />);
  expect(
    screen.getByRole('button', { name: 'وقع بالهوية الرقمية' }).props.accessibilityState.disabled,
  ).toBe(true);
});
