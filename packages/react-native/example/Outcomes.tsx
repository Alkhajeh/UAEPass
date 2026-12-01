import React from 'react';
import { Text, View } from 'react-native';
import { signInMessage, type Result } from '@alkhajeh/uaepass-react-native';
import type { Locale } from './backend';
import { translate, useStyles } from './ui';

const outcomes = {
  cancelled: ['Cancellation', 'الإلغاء'],
  authorizationFailed: ['Technical failure', 'خطأ تقني'],
  ineligibleAccount: ['Ineligible account', 'حساب غير مؤهل'],
  registeredUsersOnly: ['Registered users only', 'للمستخدمين المسجلين'],
  uaeNationalsOnly: ['UAE nationals only', 'لمواطني دولة الإمارات'],
} as const;
export function Outcomes({ locale }: { locale: Locale }) {
  const tr = translate(locale),
    s = useStyles();
  return (
    <>
      <Text style={s.text}>
        {tr('Preview the SDK messages offline.', 'معاينة دون الاتصال بالهوية الرقمية.')}
      </Text>
      {(Object.keys(outcomes) as (keyof typeof outcomes)[]).map((reason) => {
        const result: Result<never> =
          reason === 'cancelled' ? { type: 'cancelled' } : { type: 'failure', reason };
        return (
          <View key={reason} style={s.section}>
            <Text style={s.subheading}>{outcomes[reason][locale === 'ar' ? 1 : 0]}</Text>
            <Text style={s.text}>
              {signInMessage(result, locale, tr('the demo app', 'التطبيق التجريبي'))}
            </Text>
          </View>
        );
      })}
    </>
  );
}
