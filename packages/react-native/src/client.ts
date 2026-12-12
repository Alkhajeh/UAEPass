import { URL } from 'react-native-url-polyfill';
import Native from './specs/NativeUaePassMobile';
import { isInstalled } from './handoff';
import { exclusive, present, currentPresenter } from './session';
import {
  apiHost,
  approvalProcess,
  authorizeUrl,
  cancelled,
  failed,
  grantResult,
  matchesQuery,
  one,
  validate,
  UaePassSigningLaunchError,
} from './protocol';
import type { Approval, Configuration, Environment, Grant, Result } from './protocol';
export interface Options {
  locale?: string;
  signal?: AbortSignal;
}
export function language(locale?: string): 'en' | 'ar' {
  return (locale ?? Intl.DateTimeFormat().resolvedOptions().locale)
    .split(/[-_]/)[0]
    .toLowerCase() === 'ar'
    ? 'ar'
    : 'en';
}
type Exchange<T> = { exchangeCode: (grant: Grant) => Promise<Result<T>> };

function configuration(config: Configuration) {
  validate(config);
  return Object.freeze({
    ...config,
    scopes: config.scopes && Object.freeze([...config.scopes]),
  });
}

async function request(
  config: Configuration,
  options: Options,
  username?: string,
): Promise<Result<Grant>> {
  try {
    if (options.signal?.aborted) return cancelled;
    const state = Native.randomState(),
      locale = language(options.locale);
    const owner = currentPresenter();
    if (!owner) return failed('authorizationFailed');
    const installed = await isInstalled(config.environment === 'staging');
    if (currentPresenter() !== owner) return cancelled;
    const result = await present(
      {
        initial: authorizeUrl(config, state, installed, locale, username),
        state,
        language: locale,
        environment: config.environment,
        scheme: config.callbackScheme,
        redirect: new URL(config.redirectUri),
        onRedirect: (url) => grantResult(url, config, state),
      },
      options.signal,
    );
    if (result === null) return cancelled;
    return typeof result === 'boolean' ? failed('authorizationFailed') : result;
  } catch {
    return failed('authorizationFailed');
  }
}

function exchange<T>(config: Configuration, options: Options & Exchange<T>, username?: string) {
  return exclusive<Result<T>>(failed('alreadyInProgress'), async () => {
    const grant = await request(config, options, username);
    if (grant.type !== 'success') return grant;
    try {
      return await options.exchangeCode(grant.value);
    } catch {
      return failed('exchangeFailed');
    }
  });
}

export class UaePassClient {
  readonly configuration: Readonly<Configuration>;
  constructor(config: Configuration) {
    this.configuration = configuration(config);
  }
  authorize(options: Options = {}): Promise<Result<Grant>> {
    return exclusive<Result<Grant>>(failed('alreadyInProgress'), () =>
      request(this.configuration, options),
    );
  }
  signIn<T>(options: Options & Exchange<T>): Promise<Result<T>> {
    return exchange(this.configuration, options);
  }
  logout(options: Options = {}): Promise<boolean> {
    return exclusive(false, async () => {
      try {
        const config = this.configuration,
          redirect = new URL(config.redirectUri);
        const url = new URL('/idshub/logout', 'https://' + apiHost(config.environment));
        url.searchParams.set('redirect_uri', config.redirectUri);
        return (
          true ===
          (await present(
            {
              initial: url.href,
              state: Native.randomState(),
              language: language(options.locale),
              environment: config.environment,
              scheme: config.callbackScheme,
              redirect,
              onRedirect: (uri) =>
                matchesQuery(uri, redirect) &&
                !uri.searchParams.has('code') &&
                !uri.searchParams.has('error'),
            },
            options.signal,
          ))
        );
      } catch {
        return false;
      }
    });
  }
}
function faceUsername(idn: string): string | undefined {
  if (typeof idn !== 'string' || !/^784(?:[0-9]{12}|-[0-9]{4}-[0-9]{7}-[0-9])$/.test(idn)) return;
  return idn.replace(/-/g, '');
}

/** Use only with a dedicated UAE PASS face verification registration. */
export class UaePassFaceVerificationClient {
  readonly configuration: Readonly<Configuration>;
  constructor(config: Configuration) {
    this.configuration = configuration(config);
    if (this.configuration.clientId.trim().toLowerCase() === 'sandbox_stage') {
      throw new TypeError('Provide a dedicated UAE PASS face verification client ID');
    }
  }

  /** Requests a code for the backend to verify against the signed-in user. */
  async authorize(options: Options & { idn: string }): Promise<Result<Grant>> {
    const username = faceUsername(options.idn);
    if (!username) return failed('authorizationFailed');
    return exclusive<Result<Grant>>(failed('alreadyInProgress'), () =>
      request(this.configuration, options, username),
    );
  }

  async verify<T>(options: Options & { idn: string } & Exchange<T>): Promise<Result<T>> {
    const username = faceUsername(options.idn);
    if (!username) return failed('authorizationFailed');
    return exchange(this.configuration, options, username);
  }
}

export class UaePassSigningClient {
  constructor(readonly environment: Environment) {
    if (!['staging', 'production'].includes(environment))
      throw new TypeError('Invalid UAE PASS environment');
  }
  async openApproval(input: Approval & Options): Promise<void> {
    const id = approvalProcess(this.environment, input),
      redirect = new URL(input.finishCallbackUri);
    const completed = await exclusive(false, async () => {
      try {
        return (
          false !==
          (await present(
            {
              initial: input.approvalUri,
              approval: input.approvalUri,
              scheme: input.callbackScheme,
              environment: this.environment,
              language: language(input.locale),
              state: Native.randomState(),
              redirect,
              onRedirect: (url) =>
                matchesQuery(url, redirect) && one(url, 'signer_process_id') === id,
            },
            input.signal,
          ))
        );
      } catch {
        return false;
      }
    });
    if (!completed) throw new UaePassSigningLaunchError('launchFailed');
  }
}
