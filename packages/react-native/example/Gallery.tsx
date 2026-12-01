import React, { useState } from 'react';
import { setStringAsync } from 'expo-clipboard';
import { Image, Pressable, Text, View } from 'react-native';
import {
  type ButtonShape,
  type ButtonContent,
  type ButtonStyle,
} from '@alkhajeh/uaepass-react-native';
// The first-party gallery displays the exact packaged variants, including interaction states.
import { buttonArtwork } from '@alkhajeh/uaepass-react-native/dist/buttonArtwork';
import { type Locale } from './backend';
import { Action, Choices, translate, useStyles } from './ui';

const contentLabels = {
  signIn: ['Sign in with UAE PASS', 'تسجيل الدخول بالهوية الرقمية (Sign in)'],
  login: ['Login with UAE PASS', 'تسجيل الدخول بالهوية الرقمية (Login)'],
  registerAccount: [
    'Register Account with UAE PASS',
    'إنشاء حساب بالهوية الرقمية (Register account)',
  ],
  signUp: ['Sign up with UAE PASS', 'إنشاء حساب بالهوية الرقمية (Sign up)'],
  authorize: ['Authorize Using UAE PASS', 'طلب المشاركة عبر الهوية الرقمية'],
  logoOnly: ['Logo only', 'شعار فقط'],
  sign: ['Sign with UAE PASS', 'وقع بالهوية الرقمية'],
} as const;
type Content = ButtonContent | 'sign';
type Style = ButtonStyle | 'default';
const stylesList: Style[] = ['default', 'white', 'whiteOutline', 'black'];
const shapes: ButtonShape[] = ['rounded', 'fullyRounded', 'squareCorners'];
const shapeLabels = {
  rounded: ['Rounded corners', 'زوايا مستديرة'],
  fullyRounded: ['Pill', 'كبسولة'],
  squareCorners: ['Square corners', 'زوايا قائمة'],
} as const;
const iconShapes = {
  rounded: ['Rounded square', 'مربع بزوايا مستديرة'],
  fullyRounded: ['Circle', 'دائرة'],
  squareCorners: ['Square', 'مربع'],
} as const;
const styleLabels = {
  default: ['Theme default', 'حسب السمة'],
  white: ['Solid white', 'أبيض سادة'],
  whiteOutline: ['White with outline', 'أبيض بإطار'],
  black: ['Solid black', 'أسود سادة'],
} as const;
const states = {
  focused: ['Focused', 'في حالة التركيز'],
  pressed: ['Pressed', 'تم الضغط'],
  disabled: ['Disabled', 'معطّل'],
} as const;
const keys = <T extends object>(o: T) => Object.keys(o) as (keyof T & string)[];
export function Gallery({ locale }: { locale: Locale }) {
  const tr = translate(locale),
    i = locale === 'ar' ? 1 : 0,
    s = useStyles();
  const [background, setBackground] = useState<'light' | 'dark'>('light'),
    [expanded, setExpanded] = useState(false),
    [choose, setChoose] = useState(false);
  const [content, setContent] = useState<Content>('signIn'),
    [shape, setShape] = useState<ButtonShape>('rounded'),
    [style, setStyle] = useState<Style>('default');
  const [copied, setCopied] = useState('');
  const dark = background === 'dark',
    ink = dark ? '#f6faf7' : '#1a211c',
    color = style === 'default' ? (dark ? 'white' : 'whiteOutline') : style;
  const snippet = [
    '<' + (content === 'sign' ? 'UaePassSignDocumentButton' : 'UaePassSignInButton'),
    ...(content === 'sign'
      ? ['  onPress={beginSigning}']
      : ['  client={client}', '  onResult={handleResult}', '  content="' + content + '"']),
    '  locale="' + locale + '"',
    '  shape="' + shape + '"',
    ...(style === 'default' ? [] : ['  style="' + style + '"']),
    '/>',
  ].join('\n');
  function preview(state: 'active' | keyof typeof states) {
    const source = buttonArtwork(content, locale, shape, color, state);
    const size = Image.resolveAssetSource(source);
    if (!size?.width || !size.height) return null;
    const { width, height } = size;
    return (
      <Image
        accessible
        accessibilityLabel={contentLabels[content][i]}
        source={source}
        resizeMode="contain"
        style={{ width: (50 * width) / height, maxWidth: '100%', height: 50, alignSelf: 'center' }}
      />
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <View style={[s.between, { flexWrap: 'wrap' }]}>
        <Text style={s.text}>{tr('Preview background', 'خلفية المعاينة')}</Text>
        <Choices
          values={['light', 'dark']}
          value={background}
          change={setBackground}
          resolve={(v) => (v === 'light' ? tr('Light', 'فاتحة') : tr('Dark', 'داكنة'))}
        />
      </View>
      <View
        style={[
          s.section,
          { paddingTop: 20, backgroundColor: dark ? '#242825' : '#f4f6f5', gap: 12 },
        ]}
      >
        {preview('active')}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={s.between}
        >
          <Text style={[s.text, { color: ink, paddingVertical: 10 }]}>
            {tr('Interaction states', 'حالات التفاعل')}
          </Text>
          <Text style={{ color: ink }}>{expanded ? '⌃' : '⌄'}</Text>
        </Pressable>
        {expanded &&
          keys(states).map((state) => (
            <View key={state} style={{ gap: 4 }}>
              <Text style={{ color: ink, textAlign: 'center' }}>{states[state][i]}</Text>
              {preview(state)}
            </View>
          ))}
      </View>
      <Text style={s.text}>{tr('Button content', 'محتوى الزر')}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: choose }}
        onPress={() => setChoose(!choose)}
        style={[s.action, s.between]}
      >
        <Text style={[s.text, { flex: 1 }]}>{contentLabels[content][i]}</Text>
        <Text style={s.text}>⌄</Text>
      </Pressable>
      {choose && (
        <View style={s.section}>
          {keys(contentLabels).map((v) => (
            <Action
              key={v}
              label={contentLabels[v][i]}
              selected={v === content}
              onPress={() => {
                setContent(v);
                setChoose(false);
              }}
            />
          ))}
        </View>
      )}
      <Text style={s.text}>{tr('Shape', 'الشكل')}</Text>
      <Choices
        values={shapes}
        value={shape}
        change={setShape}
        resolve={(v) => (content === 'logoOnly' ? iconShapes : shapeLabels)[v][i]}
      />
      <Text style={s.text}>{tr('Style', 'النمط')}</Text>
      <Choices
        values={stylesList}
        value={style}
        change={setStyle}
        resolve={(v) => styleLabels[v][i]}
      />
      <View style={{ alignItems: 'flex-start' }}>
        <Action
          link
          label={tr('Copy React Native snippet', 'نسخ كود React Native')}
          onPress={async () => {
            if (await setStringAsync(snippet)) setCopied(snippet);
          }}
        />
      </View>
      {copied === snippet && (
        <Text accessibilityLiveRegion="polite" style={s.secondary}>
          {tr('Snippet copied', 'تم النسخ')}
        </Text>
      )}
      <Text
        selectable
        style={[
          s.secondary,
          { writingDirection: 'ltr', textAlign: 'left', fontFamily: 'monospace' },
        ]}
      >
        {snippet}
      </Text>
    </View>
  );
}
