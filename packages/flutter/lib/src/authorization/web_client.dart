import 'dart:convert';

import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/widgets.dart';

import '../platform/browser.dart';
import 'configuration.dart';
import 'flow.dart';
import 'result.dart';

/// Authorizes users with UAE PASS in the current browser tab.
final class UaePassWebClient {
  UaePassWebClient(UaePassWebConfiguration configuration)
    : this._(configuration, face: false);

  UaePassWebClient._(this.configuration, {required bool face})
    : _face = face,
      _sessionKey =
          '${_sessionPrefix(face)}${jsonEncode([configuration.environment.name, configuration.clientId, configuration.redirectUri.toString()])}';

  final UaePassWebConfiguration configuration;
  final String _sessionKey;
  final bool _face;
  static String _sessionPrefix(bool face) =>
      face ? 'uaepass.face.' : 'uaepass.authorization.';

  static const _attemptLifetime = Duration(minutes: 10);
  static const _failure = UaePassFailure<Never>(
    UaePassFailureReason.authorizationFailed,
  );

  /// Starts authorization by navigating the current tab to UAE PASS.
  ///
  /// Success means navigation was requested. Complete the new page's attempt
  /// with [completeAuthorization] or [completeSignIn] at startup.
  UaePassResult<void> startAuthorization({
    Locale locale = const Locale('en'),
  }) => _start(locale);

  UaePassResult<void> _start(Locale locale, {String? username}) {
    final browser = UaePassBrowser.instance;
    final redirect = configuration.redirectUri;
    try {
      if (browser == null || !sharesUaePassOrigin(browser.location, redirect)) {
        return _failure;
      }

      final state = generateUaePassState();
      final uri = buildUaePassAuthorizationUri(
        environment: configuration.environment,
        redirectUri: redirect,
        clientId: configuration.clientId,
        state: state,
        scopes: configuration.scopes,
        username: username,
        language: locale.languageCode == 'ar' ? 'ar' : 'en',
      );
      browser.writeSession(
        _sessionKey,
        jsonEncode({
          'state': state,
          'startedAt': DateTime.now().millisecondsSinceEpoch,
        }),
      );
      try {
        browser.navigate(uri);
      } catch (_) {
        browser.removeSession(_sessionKey);
        rethrow;
      }
      return const UaePassSuccess<void>(null);
    } catch (_) {
      return _failure;
    }
  }

  /// Validates and consumes the current callback before returning a grant.
  ///
  /// Call once at startup, before routing. Returns `null` on ordinary loads.
  UaePassResult<UaePassAuthorizationGrant>? completeAuthorization() {
    final browser = UaePassBrowser.instance;
    if (browser == null) return null;

    final redirect = configuration.redirectUri;
    try {
      final current = browser.location;
      if (!matchesUaePassRedirect(current, redirect)) return null;
      final query = readUaePassQuery(current);
      if (query != null &&
          !query.keys.any(const {'code', 'state', 'error'}.contains)) {
        return null;
      }

      var defer = false;
      try {
        final state = _pendingState(browser, _sessionKey);
        if (state == null || !listEquals(query?['state'], [state])) {
          if (query?['state'] case [final incoming]) {
            defer = _otherFlowOwns(browser, current, incoming);
            if (defer) return null;
          }
          return _failure;
        }
        browser.removeSession(_sessionKey);
        return parseUaePassAuthorizationResult(current, redirect, state);
      } finally {
        if (!defer) browser.replaceUrl(redirect);
      }
    } catch (_) {
      return _failure;
    }
  }

  // Different registrations can share a callback. Only a live attempt for
  // this redirect and this exact state may take ownership of the return.
  bool _otherFlowOwns(UaePassBrowser browser, Uri current, String incoming) {
    final prefix = _sessionPrefix(!_face);
    for (final key in browser.sessionKeys) {
      if (!key.startsWith(prefix) || _pendingState(browser, key) != incoming) {
        continue;
      }
      if (jsonDecode(key.substring(prefix.length)) case [
        _,
        _,
        final String value,
      ]) {
        final redirect = Uri.parse(value);
        return matchesUaePassRedirect(current, redirect) &&
            matchesUaePassRedirectQuery(current.queryParametersAll, redirect);
      }
    }
    return false;
  }

  String? _pendingState(UaePassBrowser browser, String key) {
    final attempt = browser.readSession(key);
    if (attempt == null) return null;
    try {
      if (jsonDecode(attempt)
          case {'state': final String state, 'startedAt': final int time}
          when state.isNotEmpty) {
        final age = DateTime.now().millisecondsSinceEpoch - time;
        if (age >= 0 && age < _attemptLifetime.inMilliseconds) return state;
      }
    } on FormatException {
      // Discard an unreadable attempt just like an expired one.
    }
    if (key == _sessionKey) browser.removeSession(key);
    return null;
  }

  /// Completes a callback and exchanges its grant for an app-owned session.
  ///
  /// Returns `null` when this page load is outside the authorization callback.
  Future<UaePassResult<T>?> completeSignIn<T>({
    required UaePassCodeExchange<T> exchangeCode,
  }) async {
    final result = completeAuthorization();
    return result == null ? null : exchangeUaePassResult(result, exchangeCode);
  }

  /// Builds the UAE PASS logout URL for a return to the app's origin.
  ///
  /// Invalidate the app session before redirecting the user to this URL.
  Uri logoutUri({required Uri redirectUri}) {
    if (!sharesUaePassOrigin(redirectUri, configuration.redirectUri) ||
        redirectUri.userInfo.isNotEmpty ||
        redirectUri.hasFragment) {
      throw ArgumentError.value(
        redirectUri,
        'redirectUri',
        'Use a logout return URL on the configured origin.',
      );
    }
    return buildUaePassLogoutUri(configuration.environment, redirectUri);
  }
}

/// Requests confirmation in the current tab using a dedicated face registration.
final class UaePassWebFaceVerificationClient {
  UaePassWebFaceVerificationClient(UaePassWebConfiguration configuration)
    : _client = UaePassWebClient._(configuration, face: true) {
    validateFaceClientId(configuration.clientId);
  }

  final UaePassWebClient _client;
  UaePassWebConfiguration get configuration => _client.configuration;

  /// Starts navigation. Complete the callback once on page load.
  UaePassResult<void> startAuthorization({
    required String idn,
    Locale locale = const Locale('en'),
  }) {
    final username = faceUsername(idn);
    if (username == null) return UaePassWebClient._failure;
    return _client._start(locale, username: username);
  }

  /// Consumes a face grant for backend verification, or returns null on ordinary loads.
  UaePassResult<UaePassAuthorizationGrant>? completeAuthorization() =>
      _client.completeAuthorization();

  /// Completes a face callback with the host's backend verification result.
  Future<UaePassResult<T>?> completeVerification<T>({
    required UaePassCodeExchange<T> exchangeCode,
  }) => _client.completeSignIn(exchangeCode: exchangeCode);
}
