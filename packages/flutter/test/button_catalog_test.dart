import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:uaepass/src/branding/button_artwork.dart';
import 'package:uaepass/src/branding/button_vector_loader.dart';

void main() {
  testWidgets('maps every wording, icon, and state to its official assets', (
    tester,
  ) async {
    final source = jsonDecode(
      File('../../shared/button-artwork/manifest.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final variants = source['variants'] as Map<String, dynamic>;
    final catalog = jsonDecode(
      File('assets/button-vectors.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final webCatalogs = <String, Map<String, dynamic>>{};
    String drawing(Map<String, dynamic> data, String name) {
      final parts = data['drawings'][data['variants'][name]][2] as List;
      return parts.map((index) => data['fragments'][index]).join();
    }

    Future<void> check(UaePassButtonArtwork preview, String name) async {
      await tester.pumpWidget(MaterialApp(home: Center(child: preview)));
      final image = tester.widget<UaePassArtworkImage>(
        find.byType(UaePassArtworkImage),
      );
      expect(image.variant, name);
      expect(image.height, 50, reason: name);
      if (name.startsWith('icon/')) {
        expect(image.width, 50, reason: name);
      } else {
        final wording = source['labels'][name.split('/').first][image.language];
        expect(
          image.width,
          closeTo(wording['width'] as num, .001),
          reason: name,
        );
        expect(
          preview.label.localizedLabel(Locale(image.language)),
          wording['text'],
          reason: name,
        );
      }
      final canonical = variants[name] as String;
      final index = catalog['variants'][name];
      expect(index, isA<int>(), reason: name);
      expect(index, catalog['variants'][canonical], reason: name);
      final path = ButtonVectorLoader.assetFor(
        name,
        web: true,
      ).substring('packages/uaepass/'.length);
      final web = webCatalogs.putIfAbsent(
        path,
        () => jsonDecode(File(path).readAsStringSync()) as Map<String, dynamic>,
      );
      expect(drawing(web, name), drawing(catalog, name), reason: name);
    }

    for (final shape in UaePassButtonShape.values) {
      final shapeName = switch (shape) {
        UaePassButtonShape.rounded => 'rounded',
        UaePassButtonShape.fullyRounded => 'fully_rounded',
        UaePassButtonShape.squareCorners => 'square_corners',
      };
      for (final style in UaePassButtonStyle.values) {
        final styleName = style == UaePassButtonStyle.whiteOutline
            ? 'white_outline'
            : style.name;
        for (final state in UaePassButtonState.values) {
          final filename = '${shapeName}_${styleName}_${state.name}';
          await check(
            UaePassButtonArtwork.icon(shape: shape, style: style, state: state),
            'icon/$filename',
          );
          for (final language in ['en', 'ar']) {
            for (final label in UaePassButtonLabel.values) {
              final directory = switch (label) {
                UaePassButtonLabel.signIn => 'sign_in',
                UaePassButtonLabel.signUp => 'sign_up',
                UaePassButtonLabel.registerAccount => 'register_account',
                _ => label.name,
              };
              await check(
                UaePassButtonArtwork.text(
                  label: label,
                  locale: Locale(language),
                  shape: shape,
                  style: style,
                  state: state,
                ),
                '$directory/$language/$filename',
              );
            }
          }
        }
      }
    }
    expect(variants, hasLength(468));
    expect(catalog['variants'], hasLength(468));
    expect(webCatalogs, hasLength(39));
  });
}
