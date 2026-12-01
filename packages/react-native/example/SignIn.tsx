import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import {
  signInMessage,
  UaePassSignInButton,
  type Grant,
  type Result,
} from '@alkhajeh/uaepass-react-native';
import { exchange, BackendError, type Locale } from './backend';
import { client } from './config';
import { Action, translate, useStyles } from './ui';

export function SignIn({ locale, backend }: { locale: Locale; backend: boolean }) {
  const tr = translate(locale),
    s = useStyles();
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(false);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  async function finish(result: Result<Grant>) {
    const signal = lifetime.current.signal;
    if (signal.aborted) return;
    setRetry(false);
    if (result.type !== 'success') {
      setMessage(signInMessage(result, locale, tr('the demo app', 'التطبيق التجريبي')) ?? '');
      setBusy(false);
      return;
    }
    if (!backend) {
      setMessage(tr('Authorization complete', 'اكتمل التفويض'));
      setBusy(false);
      return;
    }
    setBusy(true);
    setMessage(tr('Verifying authorization', 'جارٍ التحقق من التفويض'));
    try {
      await exchange(result.value.code, signal);
      if (!signal.aborted) setMessage(tr('Backend exchange complete', 'اكتمل التحقق من التفويض'));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof BackendError && error.code === 'connection') {
        setRetry(true);
        setMessage(
          tr(
            'Can’t reach the local backend. Start it and try again.',
            'تعذّر الاتصال بالخادم المحلي. شغّله وحاول مرة أخرى.',
          ),
        );
      } else
        setMessage(
          signInMessage(
            { type: 'failure', reason: 'exchangeFailed' },
            locale,
            tr('the demo app', 'التطبيق التجريبي'),
          ) ?? '',
        );
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  async function retryAuthorization() {
    if (busy) return;
    setRetry(false);
    setBusy(true);
    setMessage(tr('Verifying authorization', 'جارٍ التحقق من التفويض'));
    await finish(await client.authorize({ locale, signal: lifetime.current.signal }));
  }
  return (
    <View style={s.centered}>
      <Text style={[s.heading, { fontSize: 24, textAlign: 'center' }]}>
        {tr('Sign in to the demo app', 'تسجيل الدخول إلى التطبيق التجريبي')}
      </Text>
      {!retry && (
        <UaePassSignInButton client={client} locale={locale} enabled={!busy} onResult={finish} />
      )}
      {!!message && (
        <Text accessibilityLiveRegion="polite" style={[s.text, { textAlign: 'center' }]}>
          {message}
        </Text>
      )}
      {retry && (
        <Action
          link
          label={tr('Retry', 'إعادة المحاولة')}
          onPress={() => void retryAuthorization()}
        />
      )}
    </View>
  );
}
