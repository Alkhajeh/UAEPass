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
export class UaePassClient {
  readonly configuration: Readonly<Configuration>;
  constructor(config: Configuration) {
    validate(config);
    this.configuration = Object.freeze({
      ...config,
      scopes: config.scopes && Object.freeze([...config.scopes]),
    });
  }
  private async request(options: Options): Promise<Result<Grant>> {
    try {
      if (options.signal?.aborted) return cancelled;
      const config = this.configuration,
        state = Native.randomState(),
        locale = language(options.locale);
      const owner = currentPresenter();
      if (!owner) return failed('authorizationFailed');
      const installed = await isInstalled(config.environment === 'staging');
      if (currentPresenter() !== owner) return cancelled;
      const result = await present(
        {
          initial: authorizeUrl(config, state, installed, locale),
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
  authorize(options: Options = {}): Promise<Result<Grant>> {
    return exclusive<Result<Grant>>(failed('alreadyInProgress'), () => this.request(options));
  }
  signIn<T>(
    options: Options & { exchangeCode: (grant: Grant) => Promise<Result<T>> },
  ): Promise<Result<T>> {
    return exclusive<Result<T>>(failed('alreadyInProgress'), async () => {
      const grant = await this.request(options);
      if (grant.type !== 'success') return grant;
      try {
        return await options.exchangeCode(grant.value);
      } catch {
        return failed('exchangeFailed');
      }
    });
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
