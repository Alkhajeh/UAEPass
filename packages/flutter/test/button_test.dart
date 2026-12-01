import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:uaepass/src/branding/button_artwork.dart'
    show UaePassArtworkImage, UaePassButtonLabel;
import 'package:uaepass/src/presentation/branded_button.dart';
import 'package:uaepass/uaepass.dart';

void main() {
  testWidgets('signing button activates and uses the localized signing label', (
    tester,
  ) async {
    var presses = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Center(
          child: UaePassSignDocumentButton(onPressed: () => presses++),
        ),
      ),
    );
    expect(find.bySemanticsLabel('Sign with UAE PASS'), findsOneWidget);
    final key = tester
        .widget<UaePassArtworkImage>(find.byType(UaePassArtworkImage))
        .variant;
    expect(key, startsWith('sign/en/'));
    await tester.tap(find.byType(UaePassSignDocumentButton));
    expect(presses, 1);

    await tester.pumpWidget(
      const MaterialApp(
        home: Center(
          child: UaePassSignDocumentButton(
            locale: Locale('ar'),
            onPressed: null,
          ),
        ),
      ),
    );
    expect(find.bySemanticsLabel('وقع بالهوية الرقمية'), findsOneWidget);
    expect(
      tester.widget<TextButton>(find.byType(TextButton)).onPressed,
      isNull,
    );
  });

  testWidgets(
    'preserves artwork, tap target, semantics, and keyboard feedback',
    (tester) async {
      var actions = 0;

      Future<void> show({
        required bool enabled,
        Brightness brightness = Brightness.light,
        UaePassButtonStyle? style,
      }) => tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 190,
                child: BrandedButton(
                  label: UaePassButtonLabel.signIn,
                  style: style,
                  locale: const Locale('ar'),
                  onPressed: enabled ? () => actions++ : null,
                ),
              ),
            ),
          ),
        ),
      );

      String asset() => tester
          .widget<UaePassArtworkImage>(find.byType(UaePassArtworkImage))
          .variant;
      await show(enabled: true);
      expect(asset(), endsWith('sign_in/ar/rounded_white_outline_active'));
      expect(
        find.bySemanticsLabel('تسجيل الدخول بالهوية الرقمية'),
        findsOneWidget,
      );
      final artworkSize = tester.getSize(find.byType(UaePassArtworkImage));
      final targetSize = tester.getSize(find.byType(TextButton));
      expect(artworkSize.height, greaterThanOrEqualTo(30));
      expect(artworkSize.width / artworkSize.height, closeTo(304 / 50, .001));
      expect(targetSize.height, greaterThanOrEqualTo(48));

      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
      expect(asset(), endsWith('sign_in/ar/rounded_white_outline_focused'));
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      expect(actions, 1);

      final gesture = await tester.startGesture(
        tester.getCenter(find.byType(TextButton)),
      );
      await tester.pump();
      expect(asset(), endsWith('sign_in/ar/rounded_white_outline_pressed'));
      await gesture.cancel();
      await tester.pump();

      await show(enabled: false, brightness: Brightness.dark);
      await tester.pumpAndSettle();
      expect(asset(), endsWith('sign_in/ar/rounded_white_disabled'));
      await tester.tap(find.byType(TextButton));
      expect(actions, 1);

      await show(
        enabled: false,
        brightness: Brightness.dark,
        style: UaePassButtonStyle.black,
      );
      await tester.pumpAndSettle();
      expect(asset(), endsWith('sign_in/ar/rounded_black_disabled'));
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('keeps sign-in artwork legible in both locales', (tester) async {
    var actions = 0;

    for (final (language, ratio, label) in const [
      ('en', 264 / 50, 'Sign in with UAE PASS'),
      ('ar', 304 / 50, 'تسجيل الدخول بالهوية الرقمية'),
    ]) {
      Future<void> show({required double width, double height = 60}) =>
          tester.pumpWidget(
            MaterialApp(
              home: Center(
                child: SizedBox(
                  width: width,
                  height: height,
                  child: BrandedButton(
                    label: UaePassButtonLabel.signIn,
                    locale: Locale(language),
                    onPressed: () => actions++,
                  ),
                ),
              ),
            ),
          );

      final image = find.byType(UaePassArtworkImage);
      final button = find.bySemanticsLabel(label);
      final minimumWidthWithMargin = 30 * ratio + 6;

      await show(width: minimumWidthWithMargin + 1);
      expect(button, findsOneWidget);
      final size = tester.getSize(image);
      expect(size.width, greaterThanOrEqualTo(140));
      expect(size.height, greaterThanOrEqualTo(30));
      expect(size.width / size.height, closeTo(ratio, .001));

      await show(width: minimumWidthWithMargin - 1);
      expect(tester.getSize(image), const Size.square(50));
      expect(
        tester.widget<UaePassArtworkImage>(image).variant,
        'icon/rounded_white_outline_active',
      );
      await tester.tap(button);

      await show(width: 220, height: 35);
      expect(tester.getSize(image), const Size.square(35));
      expect(button, findsOneWidget);
      expect(tester.takeException(), isNull);
    }
    expect(actions, 2);
  });

  testWidgets('uses the localized action for a square logo-only button', (
    tester,
  ) async {
    var actions = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: BrandedButton(
              icon: true,
              label: UaePassButtonLabel.signIn,
              style: UaePassButtonStyle.black,
              locale: const Locale('ar'),
              onPressed: () => actions++,
            ),
          ),
        ),
      ),
    );
    expect(
      find.bySemanticsLabel('تسجيل الدخول بالهوية الرقمية'),
      findsOneWidget,
    );
    expect(tester.getSize(find.byType(TextButton)), const Size.square(50));
    final image = tester.widget<UaePassArtworkImage>(
      find.byType(UaePassArtworkImage),
    );
    expect(image.variant, 'icon/rounded_black_active');
    await tester.tap(find.byType(TextButton));
    expect(actions, 1);
  });
}
