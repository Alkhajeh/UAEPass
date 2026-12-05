import React, { memo, useEffect, useRef, useState } from 'react';
import { Pressable, useColorScheme, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { language, UaePassClient } from './client';
import type { Grant, Result } from './protocol';
import {
  buttonArtwork,
  buttonLabel,
  type Content,
  type ButtonContent,
  type ButtonShape,
  type ButtonState,
  type ButtonVariant,
} from './buttonArtwork';
interface Appearance {
  locale?: string;
  shape?: ButtonShape;
  variant?: ButtonVariant;
}
function useButtonVariant(variant?: ButtonVariant): ButtonVariant {
  const dark = useColorScheme() === 'dark';
  return variant ?? (dark ? 'white' : 'whiteOutline');
}
const ArtworkImage = memo(function ArtworkImage({
  content,
  lang,
  shape,
  variant,
  state,
  width,
  height,
  label,
}: {
  content: Content;
  lang: 'en' | 'ar';
  shape: ButtonShape;
  variant: ButtonVariant;
  state: ButtonState;
  width: number;
  height: number;
  label?: string;
}) {
  const xml = buttonArtwork(content, lang, shape, variant, state);
  return (
    <View
      accessible={label !== undefined}
      accessibilityRole={label === undefined ? undefined : 'image'}
      accessibilityLabel={label}
      style={{ width, height, maxWidth: '100%', alignSelf: 'center' }}
    >
      <SvgXml accessible={false} xml={xml} width="100%" height="100%" />
    </View>
  );
});

/** Static artwork for previews of the official button and its interaction states. */
export function UaePassButtonArtwork({
  content = 'signIn',
  locale,
  shape = 'rounded',
  variant,
  state = 'active',
}: Appearance & { content?: Content; state?: ButtonState }) {
  const lang = language(locale);
  const resolvedVariant = useButtonVariant(variant);
  const { text, width } = buttonLabel(content, lang);
  return (
    <ArtworkImage
      content={content}
      lang={lang}
      shape={shape}
      variant={resolvedVariant}
      state={state}
      width={content === 'logoOnly' ? 50 : width}
      height={50}
      label={text}
    />
  );
}

interface InteractiveAppearance extends Appearance {
  testID?: string;
}

function Button({
  content,
  locale,
  shape = 'rounded',
  variant,
  onPress,
  testID,
  busy = false,
}: InteractiveAppearance & { content: Content; onPress?: () => void; busy?: boolean }) {
  const lang = language(locale),
    ar = lang === 'ar',
    resolvedVariant = useButtonVariant(variant);
  const [bounds, setBounds] = useState({ width: Infinity, height: 60 }),
    [focused, setFocused] = useState(false);
  const { text: label, width: artworkWidth } = buttonLabel(content, lang);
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
        testID={testID}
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
          <ArtworkImage
            content={icon ? 'logoOnly' : content}
            lang={lang}
            shape={shape}
            variant={resolvedVariant}
            state={!onPress ? 'disabled' : pressed ? 'pressed' : focused ? 'focused' : 'active'}
            width={icon ? height : height * ratio}
            height={height}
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
}: InteractiveAppearance & {
  client: UaePassClient;
  /** Handle exchange failures here. The button waits for this callback to settle. */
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
}: InteractiveAppearance & { onPress?: (() => void) | null }) {
  return <Button {...appearance} content="sign" onPress={onPress ?? undefined} />;
}
