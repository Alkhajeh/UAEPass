import 'dart:math' as math;

import 'package:flutter_svg/flutter_svg.dart';
import 'package:material_ui/material_ui.dart';

import '../localization/locale.dart';
import 'button_vector_loader.dart';

part 'button_metadata.g.dart';

/// The official artwork to display when starting UAE PASS authentication.
enum UaePassSignInButtonContent {
  signIn(UaePassButtonLabel.signIn),
  login(UaePassButtonLabel.login),
  registerAccount(UaePassButtonLabel.registerAccount),
  signUp(UaePassButtonLabel.signUp),
  authorize(UaePassButtonLabel.authorize),

  /// Displays the UAE PASS logo with a localized sign-in accessibility label.
  logoOnly(null);

  const UaePassSignInButtonContent(this._label);

  final UaePassButtonLabel? _label;
}

UaePassButtonLabel? signInButtonLabel(UaePassSignInButtonContent content) =>
    content._label;

/// The button wordings provided by the UAE PASS artwork.
enum UaePassButtonLabel {
  signIn(_signInWording),
  login(_loginWording),
  registerAccount(_registerAccountWording),
  signUp(_signUpWording),
  authorize(_authorizeWording),
  sign(_signWording);

  const UaePassButtonLabel(this._wording);

  final ({String key, _LocalizedWording en, _LocalizedWording ar}) _wording;

  _LocalizedWording _localized(String language) =>
      language == 'ar' ? _wording.ar : _wording.en;

  /// The label as it appears in the corresponding artwork.
  String localizedLabel(Locale locale) => _localized(locale.languageCode).text;
}

typedef _LocalizedWording = ({String text, double width});

/// The shapes provided by the official UAE PASS artwork.
enum UaePassButtonShape {
  rounded('rounded'),
  fullyRounded('fully_rounded'),
  squareCorners('square_corners');

  const UaePassButtonShape(this._assetName);

  final String _assetName;
}

/// The styles provided by the official UAE PASS artwork.
enum UaePassButtonStyle {
  white('white'),
  whiteOutline('white_outline'),
  black('black');

  const UaePassButtonStyle(this._assetName);

  final String _assetName;
}

UaePassButtonStyle resolveUaePassButtonStyle(
  BuildContext context,
  UaePassButtonStyle? style,
) =>
    style ??
    (Theme.of(context).brightness == Brightness.dark
        ? UaePassButtonStyle.white
        : UaePassButtonStyle.whiteOutline);

/// The interaction states available for an artwork preview.
enum UaePassButtonState { active, focused, pressed, disabled }

/// A static preview of official UAE PASS artwork.
class UaePassButtonArtwork extends StatelessWidget {
  const UaePassButtonArtwork.text({
    super.key,
    this.label = UaePassButtonLabel.signIn,
    this.locale,
    this.shape = UaePassButtonShape.rounded,
    this.style,
    this.state = UaePassButtonState.active,
  }) : _icon = false;

  /// Previews logo-only artwork.
  const UaePassButtonArtwork.icon({
    super.key,
    this.shape = UaePassButtonShape.rounded,
    this.style,
    this.state = UaePassButtonState.active,
  }) : _icon = true,
       label = UaePassButtonLabel.signIn,
       locale = null;

  final UaePassButtonLabel label;
  final Locale? locale;
  final UaePassButtonShape shape;

  /// When omitted, follows the surrounding light or dark theme.
  final UaePassButtonStyle? style;
  final UaePassButtonState state;
  final bool _icon;

  @override
  Widget build(BuildContext context) {
    final language = resolveUaePassLocale(context, locale).languageCode;
    final resolvedStyle = resolveUaePassButtonStyle(context, style);
    return UaePassArtworkLayout(
      language: language,
      label: label,
      icon: _icon,
      builder: (context, size, icon) => UaePassArtworkImage(
        language: language,
        label: label,
        icon: icon,
        shape: shape,
        style: resolvedStyle,
        state: state,
        width: size.width,
        height: size.height,
      ),
    );
  }
}

class UaePassArtworkLayout extends StatelessWidget {
  const UaePassArtworkLayout({
    super.key,
    required this.language,
    required this.label,
    required this.icon,
    required this.builder,
    this.allowLogoFallback = false,
  });

  final String language;
  final UaePassButtonLabel label;
  final bool icon;
  final bool allowLogoFallback;
  final Widget Function(BuildContext context, Size size, bool icon) builder;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final naturalWidth = label._localized(language).width;
      final aspectRatio = naturalWidth / 50;
      // UAE PASS requires clear space of one tenth of the artwork height.
      final height = math.min(
        50.0,
        math.min(
          constraints.maxWidth / (aspectRatio + 0.2),
          constraints.maxHeight / 1.2,
        ),
      );
      final minimumTextHeight = math.max(30.0, 140 / aspectRatio);
      final showIcon =
          icon || (allowLogoFallback && height < minimumTextHeight);
      if (showIcon) {
        final side = math.min(50.0, constraints.biggest.shortestSide);
        return Center(
          widthFactor: 1,
          heightFactor: 1,
          child: builder(context, Size.square(side), true),
        );
      }

      return Center(
        widthFactor: 1,
        heightFactor: 1,
        child: Padding(
          padding: EdgeInsets.all(height / 10),
          child: builder(context, Size(height * aspectRatio, height), false),
        ),
      );
    },
  );
}

class UaePassArtworkImage extends StatelessWidget {
  const UaePassArtworkImage({
    super.key,
    required this.language,
    required this.label,
    required this.icon,
    required this.shape,
    required this.style,
    required this.state,
    required this.width,
    required this.height,
  });

  final String language;
  final UaePassButtonLabel label;
  final bool icon;
  final UaePassButtonShape shape;
  final UaePassButtonStyle style;
  final UaePassButtonState state;
  final double width;
  final double height;

  String get variant {
    final directory = icon ? 'icon' : '${label._wording.key}/$language';
    return '$directory/${shape._assetName}_${style._assetName}_${state.name}';
  }

  @override
  Widget build(BuildContext context) => SvgPicture(
    ButtonVectorLoader(DefaultAssetBundle.of(context), variant),
    width: width,
    height: height,
    fit: BoxFit.contain,
    excludeFromSemantics: true,
  );
}
