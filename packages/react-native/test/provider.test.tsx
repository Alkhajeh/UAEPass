import React from 'react';
import { Linking, Platform, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { UaePassProvider } from '../src/Provider';
import { UaePassClient, UaePassSigningClient } from '../src/client';
import Android from '../src/specs/NativeUaePassHandoffAndroid';
import Native from '../src/specs/NativeUaePassMobile';

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: jest.requireActual('react-native').View,
  SafeAreaView: jest.requireActual('react-native').View,
}));
jest.mock('../src/specs/NativeUaePassMobile', () => ({
  randomState: () => jest.requireActual('node:crypto').randomBytes(32).toString('hex'),
  downloadReview: jest.fn(async () => 'file:///private/review.pdf'),
  releaseReview: jest.fn(),
}));
jest.mock('../src/specs/NativeUaePassHandoffAndroid', () => ({
  isInstalled: jest.fn(async () => true),
  launch: jest.fn(async () => true),
}));
jest.mock(
  'react-native-pdf',
  () => (props: object) =>
    jest
      .requireActual('react')
      .createElement(jest.requireActual('react-native').View, { ...props, testID: 'pdf' }),
);
jest.mock('react-native-webview', () => ({
  WebView: (props: object) =>
    jest
      .requireActual('react')
      .createElement(jest.requireActual('react-native').View, { ...props, testID: 'browser' }),
}));
const config = {
  environment: 'staging',
  clientId: 'synthetic',
  redirectUri: 'https://example.test/cb',
  callbackScheme: 'demo',
} as const;
const client = new UaePassClient(config);
const signing = new UaePassSigningClient('staging');
const input = {
  approvalUri: 'https://stg-id.uaepass.ae/trustedx-resources/esignsp/v2/ui?signerProcessId=demo',
  finishCallbackUri: 'http://localhost:8787/finish',
  callbackScheme: 'demo',
};
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const browser = () => screen.getByTestId('browser', { includeHiddenElements: true }).props;
const navigation = (url: string) =>
  browser().onShouldStartLoadWithRequest({ url, isTopFrame: true });
beforeEach(() => {
  jest.spyOn(jest.requireActual('react-native'), 'findNodeHandle').mockReturnValue(42);
  jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});
test.each(['ios', 'android'] as const)(
  '%s app handoff resumes the same WebView once and completes sign-in',
  async (platform) => {
    jest.replaceProperty(Platform, 'OS', platform);
    let callback!: (e: { url: string }) => void;
    const remove = jest.fn();
    jest.spyOn(Linking, 'addEventListener').mockImplementation((_, fn) => {
      callback = fn;
      return { remove };
    });
    await render(<UaePassProvider />);
    let operation!: ReturnType<typeof client.authorize>;
    await act(async () => {
      operation = client.authorize();
      await flush();
    });
    const initial = browser().source.uri;
    const state = new URL(initial).searchParams.get('state');
    const launch = new URL('uaepass://digitalid-users-ids/task');
    launch.searchParams.set('successURL', 'https://stg-id.uaepass.ae/success');
    launch.searchParams.set('failureURL', 'https://stg-id.uaepass.ae/failure');
    expect(navigation(launch.href)).toBe(false);
    const rewritten = expect.stringMatching(/^uaepassstg:\/\//);
    if (platform === 'ios') {
      expect(Linking.canOpenURL).toHaveBeenCalledWith('uaepassstg://');
      expect(Linking.openURL).toHaveBeenCalledWith(rewritten);
      expect(Android!.launch).not.toHaveBeenCalled();
    } else {
      expect(Android!.isInstalled).toHaveBeenCalledWith(true);
      expect(Android!.launch).toHaveBeenCalledWith(rewritten);
      expect(Linking.openURL).not.toHaveBeenCalled();
    }
    await act(async () => callback({ url: 'demo://success?state=old' }));
    expect(browser().source.uri).toBe(initial);
    await act(async () => callback({ url: 'demo://success?state=' + state }));
    expect(browser().source.uri).toBe('https://stg-id.uaepass.ae/success');
    browser().onError({ preventDefault() {}, nativeEvent: { url: launch.href } });
    await act(async () => callback({ url: 'demo://failure?state=' + state }));
    expect(browser().source.uri).toBe('https://stg-id.uaepass.ae/success');
    await act(async () => {
      navigation(config.redirectUri + '?state=' + state + '&code=fixture');
    });
    expect(await operation).toMatchObject({ type: 'success', value: { code: 'fixture' } });
    expect(remove).toHaveBeenCalled();
  },
);
const document = input.approvalUri.split('?')[0] + '/documents/0?x_correlation_id=fixture';
async function showApproval(locale = 'en') {
  await render(<UaePassProvider />);
  let operation!: Promise<void>;
  await act(async () => {
    operation = signing.openApproval({ ...input, locale });
    await flush();
  });
  return { operation };
}
const openReview = () =>
  act(async () => {
    browser().onOpenWindow({ nativeEvent: { targetUrl: document } });
    expect(navigation(document)).toBe(false);
  });
const closeReview = () => fireEvent.press(screen.getByRole('button', { name: 'Close' }));
test.each([
  ['ar', 'إغلاق', 'rtl'],
  ['en', 'Close', 'ltr'],
])('the %s modal follows the requested language', async (locale, label, direction) => {
  await showApproval(locale);
  const close = screen.getByRole('button', { name: label });
  expect(StyleSheet.flatten(close.parent!.props.style).direction).toBe(direction);
});
test('a PDF fragment opens the private viewer without sending the fragment', async () => {
  await showApproval();
  await act(async () => {
    expect(navigation(document + '#page=1')).toBe(false);
  });
  expect(Native.downloadReview).toHaveBeenCalledWith(
    expect.any(String),
    document,
    input.approvalUri,
    42,
  );
  expect(screen.getByTestId('pdf')).toBeTruthy();
});
test.each([
  document + '&extra=x',
  document.replace('/0?', '/1?'),
  document.replace('stg-id.', 'id.'),
])('unsupported document links stay out of the browser and preserve approval: %s', async (url) => {
  await showApproval();
  await act(async () => {
    expect(navigation(url)).toBe(false);
    expect(browser().onShouldStartLoadWithRequest({ url, isTopFrame: false })).toBe(false);
    browser().onOpenWindow({ nativeEvent: { targetUrl: url } });
  });
  expect(Native.downloadReview).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toBeTruthy();
  await closeReview();
  expect(browser().source.uri).toBe(input.approvalUri);
});
test('the viewer receives only the validated local file and closing it preserves the approval', async () => {
  const { operation } = await showApproval();
  await openReview();
  expect(Native.downloadReview).toHaveBeenCalledTimes(1);
  expect(Native.downloadReview).toHaveBeenCalledWith(
    expect.any(String),
    document,
    input.approvalUri,
    42,
  );
  expect(screen.getByTestId('pdf').props.source).toEqual({ uri: 'file:///private/review.pdf' });
  const id = jest.mocked(Native.downloadReview).mock.calls[0][0];
  await closeReview();
  expect(screen.queryByTestId('pdf')).toBeNull();
  expect(browser().source.uri).toBe(input.approvalUri);
  expect(Native.releaseReview).toHaveBeenCalledWith(id);
  await openReview();
  const nextId = jest.mocked(Native.downloadReview).mock.calls[1][0];
  expect(nextId).not.toBe(id);
  await act(async () => {
    navigation(input.finishCallbackUri + '?signer_process_id=demo');
  });
  await expect(operation).resolves.toBeUndefined();
  expect(Native.releaseReview).toHaveBeenCalledWith(nextId);
  expect(Native.releaseReview).toHaveBeenCalledTimes(2);
});
test('a missing approval WebView keeps the review local to its session', async () => {
  jest.spyOn(jest.requireActual('react-native'), 'findNodeHandle').mockReturnValue(null);
  await showApproval();
  await openReview();
  expect(Native.downloadReview).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').props.children).toBe('The document could not be opened.');
  await closeReview();
  expect(browser().source.uri).toBe(input.approvalUri);
});
test('a dismissed download cannot replace a newer review or expose the provider URL to the renderer', async () => {
  let finish!: (uri: string) => void;
  jest
    .mocked(Native.downloadReview)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(document);
  await showApproval();
  await openReview();
  expect(screen.queryByTestId('pdf')).toBeNull();
  await closeReview();
  await openReview();
  await act(async () => finish('file:///private/stale.pdf'));
  expect(screen.getByText('The document could not be opened.')).toBeTruthy();
  expect(screen.queryByTestId('pdf')).toBeNull();
  await closeReview();
  expect(browser().source.uri).toBe(input.approvalUri);
});
test.each(['download', 'render'])(
  'a %s failure can be dismissed without losing the approval',
  async (failure) => {
    if (failure === 'download') {
      jest.mocked(Native.downloadReview).mockRejectedValueOnce(new Error(document));
    }
    await showApproval();
    await openReview();
    if (failure === 'render') {
      await act(async () => screen.getByTestId('pdf').props.onError(new Error(document)));
    }
    expect(screen.getByRole('alert').props.children).toBe('The document could not be opened.');
    expect(screen.queryByText(document)).toBeNull();
    await closeReview();
    expect(browser().source.uri).toBe(input.approvalUri);
    expect(Native.releaseReview).toHaveBeenCalledTimes(1);
  },
);

test('a main-frame HTTP error after a provider POST ends fallback sign-in', async () => {
  jest.mocked(Linking.canOpenURL).mockResolvedValueOnce(false);
  await render(<UaePassProvider />);
  let operation!: ReturnType<typeof client.authorize>;
  await act(async () => {
    operation = client.authorize();
    await flush();
  });
  const url = browser().source.uri;
  expect(new URL(url).searchParams.get('acr_values')).toContain('level:low');
  await act(async () => {
    browser().onHttpError({
      nativeEvent: { statusCode: 503, url: 'https://stg-id.uaepass.ae/next' },
    });
  });
  expect(await operation).toEqual({ type: 'failure', reason: 'authorizationFailed' });
});

test('signing reports a sanitized launch failure if staging requests an unavailable app', async () => {
  jest.mocked(Linking.openURL).mockRejectedValueOnce(new Error('unavailable'));
  await render(<UaePassProvider />);
  let operation!: Promise<void>;
  await act(async () => {
    operation = signing.openApproval(input);
    await flush();
  });
  const result = expect(operation).rejects.toMatchObject({
    name: 'UaePassSigningLaunchError',
    reason: 'launchFailed',
    message: 'launchFailed',
  });
  const launch = new URL('uaepass://digitalid-users-ids/task');
  launch.searchParams.set('successURL', 'https://stg-id.uaepass.ae/success');
  launch.searchParams.set('failureURL', 'https://stg-id.uaepass.ae/failure');
  await act(async () => {
    expect(navigation(launch.href)).toBe(false);
    await flush();
  });
  await result;
  expect(screen.queryByTestId('browser')).toBeNull();
});
