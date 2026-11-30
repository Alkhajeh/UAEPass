import 'dart:async';

import 'package:flutter/widgets.dart';

import '../authorization/client.dart';
import '../authorization/result.dart';
import '../branding/button_artwork.dart';
import '../localization/locale.dart';
import 'branded_button.dart';

/// Starts UAE PASS authorization and hands the result back to the app.
///
/// All artwork choices start the same authorization flow. The button is
/// disabled during authorization and until [onResult] finishes. The host owns
/// the backend exchange and signed-in session.
///
/// For the sign-in and login wordings, a compact layout uses official logo-only
/// artwork when there is insufficient space for the minimum text artwork size.
class UaePassSignInButton extends StatefulWidget {
  const UaePassSignInButton({
    super.key,
    required this.client,
    required this.onResult,
    this.content = UaePassSignInButtonContent.signIn,
    this.enabled = true,
    this.locale,
    this.shape = UaePassButtonShape.rounded,
    this.style,
  });

  final UaePassClient client;

  /// Receives a grant, cancellation, or failure while the button is mounted.
  /// Return a future to keep the button disabled while handling the result.
  final FutureOr<void> Function(UaePassResult<UaePassAuthorizationGrant>)
  onResult;

  final UaePassSignInButtonContent content;

  /// Whether the host allows the user to start an attempt.
  final bool enabled;
  final Locale? locale;
  final UaePassButtonShape shape;
  final UaePassButtonStyle? style;

  @override
  State<UaePassSignInButton> createState() => _UaePassSignInButtonState();
}

class _UaePassSignInButtonState extends State<UaePassSignInButton> {
  bool _busy = false;

  Future<void> _authorize(Locale locale) async {
    if (_busy || !widget.enabled) return;
    setState(() => _busy = true);

    try {
      final result = await widget.client.authorize(context, locale: locale);
      if (mounted) await widget.onResult(result);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final locale = resolveUaePassLocale(context, widget.locale);
    final label = signInButtonLabel(widget.content);
    final progress = locale.languageCode == 'ar'
        ? 'جارٍ تسجيل الدخول'
        : 'Signing in';

    return Semantics(
      liveRegion: _busy,
      value: _busy ? progress : null,
      child: BrandedButton(
        label: label ?? UaePassButtonLabel.signIn,
        icon: label == null,
        locale: locale,
        shape: widget.shape,
        style: widget.style,
        onPressed: widget.enabled && !_busy ? () => _authorize(locale) : null,
      ),
    );
  }
}
