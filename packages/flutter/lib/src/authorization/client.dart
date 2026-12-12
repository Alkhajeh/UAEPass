import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import '../localization/locale.dart';
import '../platform/webview_page.dart';
import 'configuration.dart';
import 'flow.dart';
import 'result.dart';

/// Authorizes users with UAE PASS on Android and iOS.
final class UaePassClient {
  UaePassClient(this.configuration);

  final UaePassConfiguration configuration;

  // All clients on the engine's UI isolate share the native callback channel.
  static bool _attemptInProgress = false;
  static const _busy = UaePassFailure<Never>(
    UaePassFailureReason.alreadyInProgress,
  );

  /// Requests an authorization grant suitable for a backend exchange.
  Future<UaePassResult<UaePassAuthorizationGrant>> authorize(
    BuildContext context, {
    Locale? locale,
  }) => _runAttempt(() => _authorize(context, locale), _busy);

  /// Authorizes and calls [exchangeCode] to establish an app-owned session.
  Future<UaePassResult<T>> signIn<T>(
    BuildContext context, {
    required UaePassCodeExchange<T> exchangeCode,
    Locale? locale,
  }) => _runAttempt(
    () async =>
        exchangeUaePassResult(await _authorize(context, locale), exchangeCode),
    _busy,
  );

  /// Ends the UAE PASS session in the embedded browser on Android and iOS.
  ///
  /// Invalidate your app's own session first. Returns true when UAE PASS
  /// returns to the configured redirect URI. Returns false if logout is
  /// dismissed, fails, or another UAE PASS operation is in progress.
  Future<bool> logout(BuildContext context) => _runAttempt(() async {
    final redirectUri = configuration.redirectUri;
    final result = await openUaePassWebView<bool>(
      context,
      flow: UaePassAppFlow(
        environment: configuration.environment,
        callbackScheme: configuration.callbackScheme,
      ),
      initialUri: (_, _) =>
          buildUaePassLogoutUri(configuration.environment, redirectUri),
      onRedirect: (uri, _) {
        if (!matchesUaePassRedirect(uri, redirectUri)) return null;
        final query = readUaePassQuery(uri);
        return uri.userInfo.isEmpty &&
            !uri.hasFragment &&
            query != null &&
            !query.keys.any(const {'code', 'error'}.contains) &&
            redirectUri.queryParametersAll.entries.every(
              (entry) => listEquals(query[entry.key], entry.value),
            );
      },
      failure: false,
    );
    return result == true;
  }, false);

  Future<T> _runAttempt<T>(Future<T> Function() run, T busyResult) async {
    if (_attemptInProgress) return busyResult;
    _attemptInProgress = true;
    try {
      return await run();
    } finally {
      _attemptInProgress = false;
    }
  }

  Future<UaePassResult<UaePassAuthorizationGrant>> _authorize(
    BuildContext context,
    Locale? locale, {
    String? username,
  }) async {
    if (!context.mounted) return const UaePassCancelled();
    final flow = UaePassAuthorizationFlow(
      configuration: configuration,
      language: resolveUaePassLocale(context, locale).languageCode,
    );
    final result =
        await openUaePassWebView<UaePassResult<UaePassAuthorizationGrant>>(
          context,
          flow: flow.appFlow,
          initialUri: (state, platform) async => flow.authorizationUri(
            state: state,
            username: username,
            appInstalled: await platform.isAppInstalled(
              configuration.environment,
            ),
          ),
          onRedirect: flow.authorizationResult,
          failure: const UaePassFailure(
            UaePassFailureReason.authorizationFailed,
          ),
          locale: locale,
        );
    return result ?? const UaePassCancelled();
  }
}

/// Requests confirmation using a dedicated UAE PASS face registration.
final class UaePassFaceVerificationClient {
  UaePassFaceVerificationClient(UaePassConfiguration configuration)
    : _client = UaePassClient(configuration) {
    validateFaceClientId(configuration.clientId);
  }

  final UaePassClient _client;
  UaePassConfiguration get configuration => _client.configuration;

  /// Requests a code for verification on the signed-in user's backend.
  Future<UaePassResult<UaePassAuthorizationGrant>> authorize(
    BuildContext context, {
    required String idn,
    Locale? locale,
  }) => _client._runAttempt(
    () => _request(context, idn, locale),
    UaePassClient._busy,
  );

  /// Completes confirmation through the host's backend verification callback.
  Future<UaePassResult<T>> verify<T>(
    BuildContext context, {
    required String idn,
    required UaePassCodeExchange<T> exchangeCode,
    Locale? locale,
  }) => _client._runAttempt(
    () async => exchangeUaePassResult(
      await _request(context, idn, locale),
      exchangeCode,
    ),
    UaePassClient._busy,
  );

  Future<UaePassResult<UaePassAuthorizationGrant>> _request(
    BuildContext context,
    String idn,
    Locale? locale,
  ) async {
    final username = faceUsername(idn);
    if (username == null) {
      return const UaePassFailure(UaePassFailureReason.authorizationFailed);
    }
    return _client._authorize(context, locale, username: username);
  }
}
