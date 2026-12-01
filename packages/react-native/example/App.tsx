import React, { useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Switch,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { UaePassProvider } from '@alkhajeh/uaepass-react-native';
import { type Locale } from './backend';
import { client } from './config';
import { Gallery } from './Gallery';
import { Outcomes } from './Outcomes';
import { Signing } from './Signing';
import { SignIn } from './SignIn';
import { Action, NavigationCard, translate, useStyles } from './ui';

type Screen = 'home' | 'signin' | 'signing' | 'gallery' | 'outcomes';
function Demo() {
  const [locale, setLocale] = useState<Locale>(() =>
    Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0] === 'ar' ? 'ar' : 'en',
  );
  const [screen, setScreen] = useState<Screen>('home'),
    [backend, setBackend] = useState(false),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const tr = translate(locale),
    rtl = locale === 'ar',
    s = useStyles(),
    dark = useColorScheme() === 'dark';
  const titles = {
    home: tr('UAE PASS example', 'مثال الهوية الرقمية'),
    signin: tr('Sign in', 'تسجيل الدخول'),
    signing: tr('Sign a document', 'وقّع مستندًا'),
    gallery: tr('Explore buttons', 'استعرض الأزرار'),
    outcomes: tr('Preview outcomes', 'معاينة النتائج'),
  };
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (screen === 'home') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setScreen('home');
      return true;
    });
    return () => sub.remove();
  }, [screen]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  async function logout() {
    if (busy) return;
    const signal = lifetime.current.signal;
    setMessage('');
    setBusy(true);
    let complete = false;
    try {
      complete = await client.logout({ locale, signal });
    } catch {
      complete = false;
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        setMessage(
          complete
            ? tr('Signed out of UAE PASS.', 'تم تسجيل الخروج من الهوية الرقمية.')
            : tr('Could not sign out. Try again.', 'تعذّر تسجيل الخروج. حاول مرة أخرى.'),
        );
      }
    }
  }
  function navigate(next: Screen) {
    setMessage('');
    setScreen(next);
  }
  const centeredTitle = Platform.OS === 'ios' && screen !== 'home';
  const toggleBackend = tr('Use local backend', 'استخدم الخادم المحلي');
  return (
    <SafeAreaView style={[s.screen, { direction: rtl ? 'rtl' : 'ltr' }]}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <View style={s.header}>
        {screen !== 'home' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('Back', 'رجوع')}
            onPress={() => navigate('home')}
            style={{ width: 44, minHeight: 44, justifyContent: 'center', alignItems: 'flex-start' }}
          >
            <Text style={[s.subheading, { fontSize: 32 }]}>{rtl ? '›' : '‹'}</Text>
          </Pressable>
        )}
        <Text
          accessibilityRole="header"
          style={[s.title, centeredTitle && { textAlign: 'center' }]}
        >
          {titles[screen]}
        </Text>
        {centeredTitle && <View style={{ width: 44 }} />}
        {screen === 'home' && (
          <Action
            link
            label={rtl ? 'English' : 'العربية'}
            disabled={busy}
            onPress={() => {
              setLocale(rtl ? 'en' : 'ar');
              setMessage('');
            }}
          />
        )}
      </View>
      <ScrollView
        key={screen}
        contentContainerStyle={[
          s.body,
          screen === 'signin' && {
            flexGrow: 1,
            justifyContent: 'center',
          },
        ]}
      >
        {screen === 'home' && (
          <>
            <Text style={s.heading}>{tr('UAE PASS sign-in', 'تسجيل الدخول بالهوية الرقمية')}</Text>
            <Text style={[s.text, { marginBottom: 14 }]}>
              {tr(
                'Try the staging sign-in flow or browse the official button styles.',
                'جرّب تسجيل الدخول في البيئة التجريبية، أو استعرض أشكال الأزرار.',
              )}
            </Text>
            <NavigationCard
              rtl={rtl}
              icon="⇥"
              title={tr('Try sign-in', 'جرّب تسجيل الدخول')}
              subtitle={tr('Uses a UAE PASS staging account', 'يتطلب حسابًا تجريبيًا')}
              disabled={busy}
              onPress={() => navigate('signin')}
            />
            <NavigationCard
              rtl={rtl}
              icon="▦"
              title={titles.gallery}
              subtitle={tr('Content, shapes, and styles', 'المحتوى والأشكال والأنماط')}
              onPress={() => navigate('gallery')}
            />
            {__DEV__ && (
              <>
                <View style={[s.between, { minHeight: 48, paddingHorizontal: 16 }]}>
                  <Text style={s.text}>{toggleBackend}</Text>
                  <Switch
                    accessibilityLabel={toggleBackend}
                    value={backend}
                    onValueChange={(v) => {
                      setBackend(v);
                      setMessage('');
                    }}
                    disabled={busy}
                  />
                </View>
                <NavigationCard
                  rtl={rtl}
                  icon="✎"
                  title={titles.signing}
                  subtitle={
                    backend
                      ? undefined
                      : tr(
                          'Enable the local backend to sign a document.',
                          'فعّل الخادم المحلي لتوقيع مستند.',
                        )
                  }
                  disabled={!backend || busy}
                  onPress={() => navigate('signing')}
                />
              </>
            )}
            <View style={{ alignItems: 'flex-start', gap: 8 }}>
              <Action
                link
                label={tr('Sign out of UAE PASS', 'تسجيل الخروج من الهوية الرقمية')}
                disabled={busy}
                onPress={() => void logout()}
              />
              <Action
                link
                label={tr('Preview sign-in outcomes', 'معاينة نتائج تسجيل الدخول')}
                onPress={() => navigate('outcomes')}
              />
            </View>
          </>
        )}
        {screen === 'signin' && <SignIn locale={locale} backend={backend} />}
        {screen === 'gallery' && <Gallery locale={locale} />}
        {screen === 'outcomes' && <Outcomes locale={locale} />}
        {screen === 'signing' && <Signing locale={locale} />}
      </ScrollView>
      {!!message && screen === 'home' && (
        <View style={[s.section, { margin: 12 }]}>
          <Text accessibilityLiveRegion="polite" style={s.text}>
            {message}
          </Text>
        </View>
      )}
    </SafeAreaView>
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <UaePassProvider>
        <Demo />
      </UaePassProvider>
    </SafeAreaProvider>
  );
}
