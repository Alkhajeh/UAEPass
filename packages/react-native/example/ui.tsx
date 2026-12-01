import React from 'react';
import { Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native';
import type { Locale } from './backend';

export const translate = (locale: Locale) => (en: string, ar: string) =>
  locale === 'ar' ? ar : en;
const palette = {
  light: {
    surface: '#f6fbf7',
    card: '#edf3ef',
    text: '#191d1b',
    secondary: '#414945',
    brand: '#126c59',
    line: '#b9c7bf',
    selected: '#c9e9dd',
  },
  dark: {
    surface: '#101512',
    card: '#202923',
    text: '#e0e5df',
    secondary: '#bec9c1',
    brand: '#8cd6bd',
    line: '#63736a',
    selected: '#244c40',
  },
};
function makeStyles(c: typeof palette.light) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.surface },
    header: {
      width: '100%',
      minHeight: 58,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 16,
    },
    title: { fontSize: 22, fontWeight: '400', color: c.text, flex: 1 },
    body: { width: '100%', maxWidth: 560, alignSelf: 'center', padding: 20, gap: 10 },
    row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    between: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    centered: { width: '100%', maxWidth: 440, alignSelf: 'center', alignItems: 'center', gap: 16 },
    heading: { fontSize: 28, fontWeight: '400', color: c.text },
    subheading: { fontSize: 19, fontWeight: '500', color: c.text },
    text: { fontSize: 16, lineHeight: 24, color: c.text },
    secondary: { fontSize: 14, lineHeight: 20, color: c.secondary },
    section: {
      borderRadius: 12,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.line,
      backgroundColor: c.card,
      padding: 16,
      gap: 8,
    },
    action: {
      minHeight: 40,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: c.line,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 7,
    },
    segmented: {
      gap: 0,
      flexWrap: 'nowrap',
      borderRadius: 30,
      borderWidth: 1,
      borderColor: c.line,
      overflow: 'hidden',
    },
    segment: {
      minHeight: 42,
      paddingHorizontal: 19,
      alignItems: 'center',
      justifyContent: 'center',
    },
    link: { minHeight: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
    actionText: { fontSize: 14, fontWeight: '500', color: c.brand, textAlign: 'center' },
    selected: { backgroundColor: c.selected, borderColor: c.brand },
    disabled: { opacity: 0.45 },
    pressed: { opacity: 0.65 },
  });
}
const light = makeStyles(palette.light),
  dark = makeStyles(palette.dark);
export function useStyles() {
  return useColorScheme() === 'dark' ? dark : light;
}
export function Action({
  label,
  onPress,
  selected,
  disabled = false,
  link = false,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  link?: boolean;
  accessibilityLabel?: string;
}) {
  const s = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        link ? s.link : s.action,
        selected && s.selected,
        pressed && s.pressed,
        disabled && s.disabled,
      ]}
    >
      <Text style={s.actionText}>{label}</Text>
    </Pressable>
  );
}
type ChoiceProps<T extends string> = {
  values: readonly T[];
  value: T;
  change: (v: T) => void;
  resolve: (v: T) => string;
  disabled?: boolean;
};
export function Choices<T extends string>({
  values,
  value,
  change,
  resolve,
  disabled,
}: ChoiceProps<T>) {
  const s = useStyles();
  return (
    <View style={s.row}>
      {values.map((v) => (
        <Action
          key={v}
          label={resolve(v)}
          selected={value === v}
          disabled={disabled}
          onPress={() => change(v)}
        />
      ))}
    </View>
  );
}
export function SegmentedChoices<T extends string>({
  values,
  value,
  change,
  resolve,
  disabled,
}: ChoiceProps<T>) {
  const s = useStyles();
  return (
    <View style={[s.row, s.segmented]}>
      {values.map((v) => (
        <Pressable
          key={v}
          accessibilityRole="button"
          accessibilityLabel={resolve(v)}
          accessibilityState={{ selected: v === value, disabled }}
          disabled={disabled}
          onPress={() => change(v)}
          style={({ pressed }) => [
            s.segment,
            v === value && s.selected,
            pressed && s.pressed,
            disabled && s.disabled,
          ]}
        >
          <Text style={s.actionText}>
            {v === value ? '✓  ' : ''}
            {resolve(v)}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
export function NavigationCard({
  title,
  subtitle,
  icon,
  rtl,
  onPress,
  disabled = false,
}: {
  title: string;
  subtitle?: string;
  icon: string;
  rtl: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  const s = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, subtitle].filter(Boolean).join('. ')}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [s.section, s.between, pressed && s.pressed]}
    >
      <Text
        accessible={false}
        style={[s.subheading, { width: 24, textAlign: 'center' }, disabled && s.disabled]}
      >
        {icon}
      </Text>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[s.text, disabled && s.disabled]}>{title}</Text>
        {subtitle && <Text style={s.secondary}>{subtitle}</Text>}
      </View>
      <Text accessible={false} style={s.subheading}>
        {rtl ? '‹' : '›'}
      </Text>
    </Pressable>
  );
}
