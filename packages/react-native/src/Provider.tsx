import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  findNodeHandle,
  Linking,
  Modal,
  Platform,
  StatusBar,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Pdf from 'react-native-pdf';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { launch } from './handoff';
import { URL } from 'react-native-url-polyfill';
import { WebView } from 'react-native-webview';
import { attach, isActive, type Session } from './session';
import {
  handoffScheme,
  isDocumentPath,
  makeHandoff,
  matchesPath,
  parse,
  providerPage,
  resume,
  reviewDocument,
} from './protocol';
import Native from './specs/NativeUaePassMobile';

type Review = { status: 'loading' | 'error' } | { status: 'ready'; source: { uri: string } };

function Browser({ session }: { session: Session }) {
  const [source, setSource] = useState({ uri: session.initial });
  const [review, setReview] = useState<Review | null>(null);
  const reviewId = useRef<string | undefined>(undefined);
  const pending = useRef<ReturnType<typeof makeHandoff>>(undefined);
  const browserContainer = useRef<React.ComponentRef<typeof View>>(null);
  const webView = useRef<WebView<unknown>>(null);
  const ar = session.language === 'ar';
  const reviewTitle = ar ? 'مراجعة المستند' : 'Review document';
  const providerTitle = ar ? 'الهوية الرقمية' : 'UAE PASS';
  useEffect(() => {
    const events = Linking.addEventListener('url', ({ url }) => {
      const callback = parse(url);
      if (!isActive(session) || !pending.current || !callback) return;
      const next = resume(callback, session.scheme, session.state, pending.current.destinations);
      if (next === undefined) return;
      pending.current = undefined;
      if (!next) session.end(false);
      else setSource({ uri: next });
    });
    return () => {
      events.remove();
      if (reviewId.current) Native.releaseReview(reviewId.current);
      reviewId.current = undefined;
    };
  }, [session]);

  function openReview(document: string, approval: string) {
    const id = Native.randomState();
    reviewId.current = id;
    const containerTag = findNodeHandle(browserContainer.current);
    if (containerTag == null) {
      setReview({ status: 'error' });
      return;
    }
    setReview({ status: 'loading' });
    void Native.downloadReview(id, document, approval, containerTag).then(
      (uri) => {
        if (reviewId.current === id) {
          setReview(
            uri.startsWith('file:///') ? { status: 'ready', source: { uri } } : { status: 'error' },
          );
        }
      },
      () => {
        if (reviewId.current === id) setReview({ status: 'error' });
      },
    );
  }

  function close() {
    if (!review) return session.end(null);
    if (reviewId.current) Native.releaseReview(reviewId.current);
    reviewId.current = undefined;
    setReview(null);
  }

  function navigate(raw: string, top: boolean) {
    if (!isActive(session)) return false;
    const url = parse(raw);
    if (url && session.approval && isDocumentPath(url)) {
      // Handle unsupported document links here too, before allowing provider pages.
      if (reviewId.current) return false;
      url.hash = '';
      if (reviewDocument(url, new URL(session.approval))) {
        openReview(url.href, session.approval);
      } else {
        setReview({ status: 'error' });
      }
      return false;
    }
    if (!top) return !!url;
    if (url && matchesPath(url, session.redirect)) {
      session.end(session.onRedirect(url));
    } else if (url && handoffScheme(url, session.environment)) {
      if (pending.current) return false;
      const handoff = makeHandoff(url, session.environment, session.scheme, session.state);
      if (!handoff) session.end(false);
      else {
        pending.current = handoff;
        void launch(handoff.launch).then(
          (opened) => {
            if (!opened && pending.current === handoff) session.end(false);
          },
          () => {
            if (pending.current === handoff) session.end(false);
          },
        );
      }
    } else if (url && providerPage(url)) {
      return true;
    } else session.end(false);
    return false;
  }
  return (
    <Modal
      visible
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
      animationType="slide"
    >
      <SafeAreaProvider>
        <SafeAreaView style={styles.screen}>
          <StatusBar barStyle="dark-content" />
          <View style={[styles.bar, { direction: ar ? 'rtl' : 'ltr' }]}>
            <Pressable accessibilityRole="button" hitSlop={10} onPress={close}>
              <Text style={{ color: '#16614b' }}>{ar ? 'إغلاق' : 'Close'}</Text>
            </Pressable>
            <Text style={styles.title}>{review ? reviewTitle : providerTitle}</Text>
          </View>
          <View style={styles.content}>
            <View
              ref={browserContainer}
              collapsable={false}
              style={[styles.content, review && Platform.OS === 'android' && styles.hidden]}
              accessibilityElementsHidden={!!review}
              importantForAccessibility={review ? 'no-hide-descendants' : 'auto'}
            >
              <WebView<unknown>
                ref={webView}
                source={source}
                originWhitelist={['*']}
                allowFileAccess={false}
                allowUniversalAccessFromFileURLs={false}
                mixedContentMode="never"
                onShouldStartLoadWithRequest={(req) => navigate(req.url, req.isTopFrame !== false)}
                onOpenWindow={({ nativeEvent }) => {
                  if (navigate(nativeEvent.targetUrl, true))
                    setSource({ uri: nativeEvent.targetUrl });
                }}
                onLoadStart={({ nativeEvent }) => {
                  if (!navigate(nativeEvent.url, true)) webView.current?.stopLoading();
                }}
                onHttpError={({ nativeEvent }) => {
                  if (nativeEvent.statusCode >= 400 && nativeEvent.statusCode < 600)
                    session.end(false);
                }}
                onError={(event) => {
                  event.preventDefault();
                  const uri = parse(event.nativeEvent.url);
                  if (!pending.current && !(uri && handoffScheme(uri, session.environment)))
                    session.end(false);
                }}
                onContentProcessDidTerminate={() => session.end(false)}
                onRenderProcessGone={() => session.end(false)}
              />
            </View>
            {review && (
              <View style={styles.review}>
                {review.status === 'ready' ? (
                  <Pdf
                    source={review.source}
                    style={styles.content}
                    trustAllCerts={false}
                    onError={() =>
                      setReview((current) => (current === review ? { status: 'error' } : current))
                    }
                  />
                ) : review.status === 'error' ? (
                  <Text accessibilityRole="alert" style={styles.message}>
                    {ar ? 'تعذّر فتح المستند.' : 'The document could not be opened.'}
                  </Text>
                ) : (
                  <ActivityIndicator
                    accessibilityLabel={ar ? 'جارٍ تحميل المستند' : 'Loading document'}
                  />
                )}
              </View>
            )}
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
export function UaePassProvider({ children }: React.PropsWithChildren) {
  const [session, setSession] = useState<Session | null>(null);
  useLayoutEffect(() => attach(setSession), []);
  return (
    <>
      {children}
      {session && <Browser key={session.state} session={session} />}
    </>
  );
}
const styles = StyleSheet.create({
  content: { flex: 1 },
  hidden: { display: 'none' },
  review: { ...StyleSheet.absoluteFill, backgroundColor: 'white', justifyContent: 'center' },
  message: { textAlign: 'center', padding: 16, color: '#171717' },
  screen: { flex: 1, backgroundColor: 'white' },
  bar: { padding: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: '#171717', fontSize: 18, fontWeight: '600' },
});
