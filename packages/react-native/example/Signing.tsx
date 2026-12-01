import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import { signInMessage, UaePassSignDocumentButton } from '@alkhajeh/uaepass-react-native';
import { callbackScheme, client, signing } from './config';
import {
  BackendError,
  checkTransaction,
  newTransaction,
  openTransaction,
  verifiedPdf,
} from './backend';
import type { Level, Locale, Status, Transaction } from './backend';
import { Action, SegmentedChoices, useStyles, translate } from './ui';

export function Signing({ locale }: { locale: Locale }) {
  const tr = translate(locale),
    styles = useStyles();
  const [level, setLevel] = useState<Level>('qualified');
  const [tx, setTx] = useState<Transaction>();
  const [status, setStatus] = useState<Status>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const task = useRef<AbortController | null>(null);
  const savedPdf = useRef<File | null>(null);

  useEffect(
    () => () => {
      task.current?.abort();
      if (savedPdf.current?.exists) savedPdf.current.delete();
    },
    [],
  );

  function reset() {
    setTx(undefined);
    setStatus(undefined);
    setMessage('');
    setUncertain(false);
  }
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return;
    const operation = new AbortController();
    task.current = operation;
    setBusy(true);
    setMessage('');
    try {
      await action(operation.signal);
    } catch (error) {
      if (operation.signal.aborted) return;
      const code = error instanceof BackendError ? error.code : 'unavailable';
      if (
        (error instanceof BackendError && (error.status === 401 || error.status === 404)) ||
        ['ineligible', 'invalid_authorization', 'authorization_required'].includes(code)
      )
        reset();
      if (code === 'start-uncertain') setUncertain(true);
      const errors: Record<string, string> = {
        connection: tr(
          'Can’t reach the local backend. Start it and try again.',
          'تعذّر الاتصال بالخادم المحلي. شغّله وحاول مرة أخرى.',
        ),
        ineligible:
          level === 'qualified'
            ? tr(
                'Qualified signing requires an SOP3 staging account with a qualified certificate.',
                'يتطلب التوقيع المؤهل حسابًا تجريبيًا من المستوى الثالث وشهادة توقيع مؤهلة.',
              )
            : tr(
                'Advanced signing requires an SOP2 or SOP3 staging account with an advanced certificate.',
                'يتطلب التوقيع المتقدم حسابًا تجريبيًا من المستوى الثاني أو الثالث وشهادة توقيع متقدمة.',
              ),
        'start-uncertain': tr(
          'The signing request could not be confirmed.',
          'تعذّر تأكيد طلب التوقيع.',
        ),
        authorization_required: tr(
          'Select Sign with UAE PASS to authorize a fresh request.',
          'اختر التوقيع بالهوية الرقمية لتفويض طلب جديد.',
        ),
        invalid_authorization: tr(
          'Sign in again to start a new request.',
          'أعد تسجيل الدخول لبدء طلب جديد.',
        ),
      };
      setMessage(
        errors[code] ??
          tr('The request could not be completed. Try again.', 'تعذّر إكمال الطلب. حاول مرة أخرى.'),
      );
    } finally {
      task.current = null;
      if (!operation.signal.aborted) setBusy(false);
    }
  }
  async function startOrResume(signal: AbortSignal) {
    const attempt = tx ?? newTransaction(level, locale);
    let code: string | undefined;
    if (!tx) {
      const result = await client.authorize({ locale, signal });
      if (signal.aborted) return;
      if (result.type !== 'success') {
        setMessage(signInMessage(result, locale, tr('the demo app', 'التطبيق التجريبي')) ?? '');
        return;
      }
      // Recover a lost PUT response with the same transaction and no second code exchange.
      setTx(attempt);
      code = result.value.code;
    }
    const result = await openTransaction(attempt, signal, code);
    if (signal.aborted) return;
    setStatus(result.status);
    if (!result.approval) return;
    let launchFailed = false;
    try {
      await signing.openApproval({
        ...result.approval,
        callbackScheme,
        locale: attempt.locale,
        signal,
      });
    } catch {
      launchFailed = true;
    }
    if (signal.aborted) return;
    const latest = await checkTransaction(attempt, signal);
    if (signal.aborted) return;
    setStatus(latest);
    if (launchFailed && latest === 'pending')
      setMessage(
        tr(
          'Approval could not be opened. Return to UAE PASS to retry.',
          'تعذّر فتح الموافقة. عُد إلى الهوية الرقمية لإعادة المحاولة.',
        ),
      );
  }
  async function check(signal: AbortSignal) {
    if (!tx) return;
    const latest = await checkTransaction(tx, signal);
    if (!signal.aborted) setStatus(latest);
  }
  async function document(signal: AbortSignal, share: boolean) {
    if (!tx || status !== 'signed') return;
    let file = savedPdf.current;
    if (!file?.exists) {
      const bytes = await verifiedPdf(tx, signal);
      if (signal.aborted) return;
      file = new File(Paths.cache, 'uaepass-signed-' + tx.id + '.pdf');
      await file.write(bytes);
      savedPdf.current = file;
    }
    if (signal.aborted) {
      if (file.exists) await file.delete();
      return;
    }
    if (share) await shareAsync(file.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' });
    else if (await file.canPreview()) await file.preview();
    else
      setMessage(
        tr(
          'Use Save or share PDF to open it with a PDF reader.',
          'اختر حفظ أو مشاركة المستند لفتحه باستخدام قارئ PDF.',
        ),
      );
  }
  const labels: Record<Status, string> = {
    pending: tr('Waiting for approval.', 'بانتظار الموافقة.'),
    processing: tr('Checking the signing result.', 'جارٍ التحقّق من نتيجة التوقيع.'),
    canceled: tr('Signing was canceled.', 'تم إلغاء التوقيع.'),
    failed: tr(
      'Signing did not produce a verified PDF.',
      'لم ينتج عن التوقيع مستند تم التحقّق منه.',
    ),
    signed: tr('Signed PDF verified.', 'تم التحقّق من المستند الموقّع.'),
  };
  return (
    <View style={styles.centered}>
      {!tx && (
        <>
          <Text style={[styles.secondary, { textAlign: 'center' }]}>
            {tr(
              'Open the document in UAE PASS before approving.',
              'افتح المستند في الهوية الرقمية قبل الموافقة.',
            )}
          </Text>
          <SegmentedChoices
            values={['qualified', 'advanced']}
            value={level}
            change={setLevel}
            disabled={busy}
            resolve={(v) => (v === 'qualified' ? tr('Qualified', 'مؤهل') : tr('Advanced', 'متقدم'))}
          />
          <UaePassSignDocumentButton
            locale={locale}
            onPress={busy ? null : () => void run(startOrResume)}
          />
        </>
      )}
      {busy && <ActivityIndicator />}
      {!!(message || status) && (
        <Text accessibilityLiveRegion="polite" style={[styles.text, { textAlign: 'center' }]}>
          {message || (status && labels[status])}
        </Text>
      )}
      {tx && !uncertain && (!status || status === 'pending') && (
        <Action
          disabled={busy}
          label={
            status
              ? tr('Return to UAE PASS', 'العودة إلى الهوية الرقمية')
              : tr('Retry', 'إعادة المحاولة')
          }
          onPress={() => void run(startOrResume)}
        />
      )}
      {tx && (status === 'pending' || status === 'processing') && (
        <Action
          disabled={busy}
          label={tr('Check signing result', 'تحقّق من نتيجة التوقيع')}
          onPress={() => void run(check)}
        />
      )}
      {status === 'signed' && (
        <>
          <Action
            disabled={busy}
            label={tr('View signed PDF', 'عرض المستند الموقّع')}
            onPress={() => void run((signal) => document(signal, false))}
          />
          <Action
            disabled={busy}
            label={tr('Save or share PDF', 'حفظ أو مشاركة المستند')}
            onPress={() => void run((signal) => document(signal, true))}
          />
        </>
      )}
      {(status === 'failed' || status === 'canceled') && (
        <Action disabled={busy} label={tr('Start again', 'ابدأ من جديد')} onPress={reset} />
      )}
    </View>
  );
}
