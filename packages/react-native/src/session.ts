import type { URL } from 'react-native-url-polyfill';
import type { Environment, Result, Grant } from './protocol';
export type Outcome = Result<Grant> | boolean | null;
export interface Screen {
  initial: string;
  state: string;
  environment: Environment;
  scheme: string;
  language: 'ar' | 'en';
  redirect: URL;
  onRedirect: (url: URL) => Outcome;
  approval?: string;
}
export interface Session extends Screen {
  end: (value: Outcome) => void;
}
type Present = (session: Session | null) => void;
let presenter: Present | undefined,
  active: Session | undefined,
  busy = false;
export const currentPresenter = () => presenter;
export function attach(present: Present) {
  if (presenter) throw new Error('Mount one UaePassProvider');
  presenter = present;
  return () => {
    if (presenter === present) {
      presenter = undefined;
      active?.end(null);
    }
  };
}
export async function exclusive<T>(busyResult: T, operation: () => Promise<T>): Promise<T> {
  if (busy) return busyResult;
  busy = true;
  try {
    return await operation();
  } finally {
    busy = false;
  }
}
export function present(screen: Screen, signal?: AbortSignal): Promise<Outcome> {
  if (signal?.aborted) return Promise.resolve(null);
  if (!presenter || active) return Promise.resolve(false);
  return new Promise((resolve) => {
    const abort = () => session.end(null);
    const session = {
      ...screen,
      end(value: Outcome) {
        if (active !== session) return;
        active = undefined;
        signal?.removeEventListener('abort', abort);
        presenter?.(null);
        resolve(value);
      },
    };
    active = session;
    signal?.addEventListener('abort', abort);
    presenter!(session);
  });
}
export function isActive(session: Session) {
  return active === session;
}
