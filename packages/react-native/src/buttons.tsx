import React, { useEffect, useRef, useState } from 'react';
import { Image, Pressable, useColorScheme, View } from 'react-native';
import { language, UaePassClient } from './client';
import type { Grant, Result } from './protocol';
import {
  buttonArtwork,
  type Content,
  type ButtonContent,
  type ButtonShape,
  type ButtonStyle,
} from './buttonArtwork';
interface Appearance {
  locale?: string;
  shape?: ButtonShape;
  style?: ButtonStyle;
}
const labels = {
  signIn: { en: ['Sign in with UAE PASS', 264], ar: ['تسجيل الدخول بالهوية الرقمية', 304] },
  login: { en: ['Login with UAE PASS', 253], ar: ['تسجيل الدخول بالهوية الرقمية', 304] },
  registerAccount: {
    en: ['Register Account with UAE PASS', 356],
    ar: ['إنشاء حساب بالهوية الرقمية', 284],
  },
  signUp: { en: ['Sign up with UAE PASS', 270], ar: ['إنشاء حساب بالهوية الرقمية', 284] },
  authorize: {
    en: ['Authorize Using UAE PASS', 301.75],
    ar: ['طلب المشاركة عبر الهوية الرقمية', 323.75],
  },
  sign: { en: ['Sign with UAE PASS', 244], ar: ['وقع بالهوية الرقمية', 225] },
} as const;
function Button({
  content,
  locale,
  shape = 'rounded',
  style,
  onPress,
  busy = false,
}: Appearance & { content: Content; onPress?: () => void; busy?: boolean }) {
  const lang = language(locale),
    ar = lang === 'ar',
    dark = useColorScheme() === 'dark';
  const [bounds, setBounds] = useState({ width: Infinity, height: 60 }),
    [focused, setFocused] = useState(false);
  const [label, artworkWidth] = labels[content === 'logoOnly' ? 'signIn' : content][lang];
  const ratio = artworkWidth / 50;
  const textHeight = Math.min(50, bounds.width / (ratio + 0.2), bounds.height / 1.2);
  const icon =
    content === 'logoOnly' ||
    (['signIn', 'login'].includes(content) && textHeight < Math.max(30, 140 / ratio));
  const height = icon ? Math.min(50, bounds.width, bounds.height) : textHeight;
  return (
    <View
      style={{
        alignSelf: 'stretch',
        alignItems: 'center',
        justifyContent: 'center',
        height: 60,
        maxHeight: '100%',
      }}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setBounds({ width, height });
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: !onPress, busy }}
        accessibilityLiveRegion={busy ? 'polite' : 'none'}
        accessibilityValue={busy ? { text: ar ? 'جارٍ تسجيل الدخول' : 'Signing in' } : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        disabled={!onPress}
        onPress={onPress}
        style={{
          minHeight: Math.min(48, bounds.height),
          minWidth: Math.min(48, bounds.width),
          padding: icon ? 0 : height / 10,
          justifyContent: 'center',
          alignItems: 'center',
        }}
      >
        {({ pressed }) => (
          <Image
            accessible={false}
            resizeMode="contain"
            fadeDuration={0}
            source={buttonArtwork(
              icon ? 'logoOnly' : content,
              lang,
              shape,
              style ?? (dark ? 'white' : 'whiteOutline'),
              !onPress ? 'disabled' : pressed ? 'pressed' : focused ? 'focused' : 'active',
            )}
            style={{ width: icon ? height : height * ratio, height }}
          />
        )}
      </Pressable>
    </View>
  );
}
export function UaePassSignInButton({
  client,
  onResult,
  enabled = true,
  content = 'signIn',
  ...appearance
}: Appearance & {
  client: UaePassClient;
  onResult: (result: Result<Grant>) => void | Promise<void>;
  enabled?: boolean;
  content?: ButtonContent;
}) {
  const [busy, setBusy] = useState(false),
    attempt = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      attempt.current?.abort();
      attempt.current = null;
    },
    [],
  );
  async function press() {
    if (attempt.current || !enabled) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    try {
      const result = await client.authorize({
        locale: appearance.locale,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) await onResult(result);
    } finally {
      if (attempt.current === controller) {
        attempt.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <Button
      {...appearance}
      content={content}
      busy={busy}
      onPress={
        enabled && !busy
          ? () => {
              void press();
            }
          : undefined
      }
    />
  );
}
export function UaePassSignDocumentButton({
  onPress,
  ...appearance
}: Appearance & { onPress?: (() => void) | null }) {
  return <Button {...appearance} content="sign" onPress={onPress ?? undefined} />;
}
