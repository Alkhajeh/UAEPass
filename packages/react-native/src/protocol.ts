import { URL } from 'react-native-url-polyfill';

export type Environment = 'staging' | 'production';
export type FailureReason =
  | 'alreadyInProgress'
  | 'authorizationFailed'
  | 'exchangeFailed'
  | 'ineligibleAccount'
  | 'registeredUsersOnly'
  | 'uaeNationalsOnly';
export type Result<T> =
  | { type: 'success'; value: T }
  | { type: 'cancelled' }
  | { type: 'failure'; reason: FailureReason };
export interface Grant {
  code: string;
  redirectUri: string;
}
export interface Configuration {
  environment: Environment;
  clientId: string;
  redirectUri: string;
  callbackScheme: string;
  scopes?: readonly string[];
}
export const failed = (reason: FailureReason): Result<never> => ({ type: 'failure', reason });
export const cancelled = { type: 'cancelled' } as const;
const cancellations = new Set([
  'invalid_request',
  'login_required',
  'access_denied',
  'cancelledOnApp',
]);
export const apiHost = (env: Environment) =>
  env === 'staging' ? 'stg-id.uaepass.ae' : 'id.uaepass.ae';
export function parse(raw: string) {
  try {
    // URL parsing otherwise normalizes empty userinfo and malformed query text.
    if (/^[^:]+:\/\/[^/?#]*@/.test(raw) || /[\\\r\n\t]/.test(raw)) return undefined;
    const url = new URL(raw);
    // The URL parser repairs missing or extra slashes, but the backend uses the original URI.
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      if (!/^https?:\/\/[^/?#]/i.test(raw) || /\s/.test(raw)) return undefined;
    }
    decodeURIComponent(url.search);
    return url;
  } catch {
    return undefined;
  }
}
function clean(url: URL) {
  return !url.href.includes('#') && !url.username && !url.password;
}
export function validScheme(value: unknown) {
  return (
    typeof value === 'string' &&
    /^[a-z][a-z0-9+.-]*$/.test(value) &&
    !['http', 'https', 'uaepass', 'uaepassstg'].includes(value)
  );
}
export function validate(config: Configuration) {
  const url = parse(config.redirectUri);
  if (
    !['staging', 'production'].includes(config.environment) ||
    !url ||
    url.protocol !== 'https:' ||
    !clean(url) ||
    !config.clientId.trim() ||
    ['code', 'state', 'error'].some((k) => url.searchParams.has(k)) ||
    !validScheme(config.callbackScheme) ||
    (config.scopes && (!config.scopes.length || config.scopes.some((s) => !s || /\s/.test(s))))
  ) {
    throw new TypeError('Invalid UAE PASS configuration');
  }
}
export function authorizeUrl(
  config: Configuration,
  state: string,
  installed: boolean,
  locale: string,
  username?: string,
) {
  const url = new URL('https://' + apiHost(config.environment) + '/idshub/authorize');
  const parameters = {
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    state,
    scope: (config.scopes ?? ['urn:uae:digitalid:profile:general']).join(' '),
    ui_locales: locale,
    acr_values: installed
      ? 'urn:digitalid:authentication:flow:mobileondevice'
      : 'urn:safelayer:tws:policies:authentication:level:low',
  };
  for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
  if (username !== undefined) url.searchParams.set('username', username);
  return url.href;
}
export const matchesPath = (url: URL, registered: URL) =>
  url.protocol === registered.protocol &&
  url.host === registered.host &&
  url.pathname === registered.pathname;
export function matchesQuery(url: URL, registered: URL) {
  if (!clean(url)) return false;
  for (const key of registered.searchParams.keys()) {
    const actual = url.searchParams.getAll(key),
      expected = registered.searchParams.getAll(key);
    if (actual.length !== expected.length || actual.some((v, i) => v !== expected[i])) return false;
  }
  return true;
}
export function one(url: URL, key: string) {
  const values = url.searchParams.getAll(key);
  return values.length === 1 ? values[0] : undefined;
}
export function grantResult(url: URL, config: Configuration, state: string): Result<Grant> {
  const registered = new URL(config.redirectUri);
  if (
    matchesPath(url, registered) &&
    matchesQuery(url, registered) &&
    one(url, 'state') === state
  ) {
    const code = one(url, 'code');
    if (code?.trim() && !url.searchParams.has('error'))
      return { type: 'success', value: { code, redirectUri: config.redirectUri } };
    if (!url.searchParams.has('code') && cancellations.has(one(url, 'error') ?? ''))
      return cancelled;
  }
  return failed('authorizationFailed');
}
export function providerPage(url: URL) {
  return (
    url.protocol === 'https:' &&
    !url.port &&
    !url.username &&
    !url.password &&
    (url.hostname === 'uaepass.ae' || url.hostname.endsWith('.uaepass.ae'))
  );
}
export function handoffScheme(url: URL, env: Environment) {
  return url.protocol === 'uaepass:' || (env === 'staging' && url.protocol === 'uaepassstg:');
}
export function makeHandoff(url: URL, env: Environment, scheme: string, state: string) {
  if (!handoffScheme(url, env) || !url.hostname || url.port || !clean(url)) return;
  const launch = new URL(
    url.href.replace(/^[^:]+:/, env === 'staging' ? 'uaepassstg:' : 'uaepass:'),
  );
  const destinations = new Map<string, string>();
  for (const [key, value] of Array.from(url.searchParams.entries())) {
    const keyName = key.toLowerCase();
    if (keyName !== 'successurl' && keyName !== 'failureurl') continue;
    const host = keyName === 'successurl' ? 'success' : 'failure';
    const target = parse(value);
    const ids = env === 'staging' ? 'stg-ids.uaepass.ae' : 'ids.uaepass.ae';
    if (
      destinations.has(host) ||
      !target ||
      !clean(target) ||
      !providerPage(target) ||
      ![apiHost(env), ids].includes(target.hostname)
    )
      return;
    destinations.set(host, target.href);
    launch.searchParams.set(key, scheme + '://' + host + '?state=' + encodeURIComponent(state));
  }
  if (destinations.size === 2) return { launch: launch.href, destinations };
}
export function resume(url: URL, scheme: string, state: string, destinations: Map<string, string>) {
  if (url.protocol !== scheme + ':' || !url.searchParams.getAll('state').includes(state))
    return undefined;
  if (!clean(url) || url.port || !['', '/'].includes(url.pathname) || one(url, 'state') !== state)
    return false;
  return destinations.get(url.hostname) ?? false;
}
export type LaunchFailure =
  'invalidApprovalUri' | 'invalidFinishCallbackUri' | 'invalidCallbackScheme' | 'launchFailed';
export class UaePassSigningLaunchError extends Error {
  constructor(public readonly reason: LaunchFailure) {
    super(reason);
    this.name = 'UaePassSigningLaunchError';
  }
}
export interface Approval {
  approvalUri: string;
  finishCallbackUri: string;
  callbackScheme: string;
}
export function approvalProcess(env: Environment, input: Approval) {
  const url = parse(input.approvalUri),
    finish = parse(input.finishCallbackUri);
  const id = url && one(url, 'signerProcessId');
  if (
    !url ||
    !clean(url) ||
    url.origin !== 'https://' + apiHost(env) ||
    url.pathname !== '/trustedx-resources/esignsp/v2/ui' ||
    !id ||
    !/^[a-zA-Z0-9_-]+$/.test(id)
  )
    throw new UaePassSigningLaunchError('invalidApprovalUri');
  if (
    !finish ||
    !clean(finish) ||
    !(
      finish.protocol === 'https:' ||
      (env === 'staging' && finish.protocol === 'http:' && finish.hostname === 'localhost')
    ) ||
    ['signer_process_id', 'status'].some((k) => finish.searchParams.has(k))
  )
    throw new UaePassSigningLaunchError('invalidFinishCallbackUri');
  if (!validScheme(input.callbackScheme))
    throw new UaePassSigningLaunchError('invalidCallbackScheme');
  return id;
}
const documentsPath = '/trustedx-resources/esignsp/v2/ui/documents';
export function isDocumentPath(url: URL) {
  return url.pathname === documentsPath || url.pathname.startsWith(documentsPath + '/');
}
export function reviewDocument(url: URL, approval: URL) {
  return (
    clean(url) &&
    url.origin === approval.origin &&
    url.pathname === documentsPath + '/0' &&
    Array.from(url.searchParams.keys()).length === 1 &&
    !!one(url, 'x_correlation_id')
  );
}
