import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:uaepass/src/branding/button_vector_loader.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('draws the official wording, logo and state for every button family', () async {
    final shared = Directory('../../shared/button-artwork');
    final manifest = jsonDecode(
      File('${shared.path}/manifest.json').readAsStringSync(),
    );
    final drawings = manifest['drawings'] as Map<String, dynamic>;
    var referenceCount = 0;
    for (final entry in drawings.entries) {
      final info = await vg.loadPicture(
        ButtonVectorLoader(rootBundle, entry.key),
        null,
      );
      final references = entry.value['references'] as Map<String, dynamic>;
      for (final density in references.entries) {
        final reference = File('${shared.path}/${density.value['path']}');
        referenceCount++;
        final codec = await ui.instantiateImageCodec(
          await reference.readAsBytes(),
        );
        final expected = (await codec.getNextFrame()).image;
        codec.dispose();
        final recorder = ui.PictureRecorder();
        final canvas = ui.Canvas(recorder);
        canvas.scale(
          expected.width / info.size.width,
          expected.height / info.size.height,
        );
        canvas.drawPicture(info.picture);
        final picture = recorder.endRecording();
        final actual = await picture.toImage(expected.width, expected.height);
        picture.dispose();

        final a = (await actual.toByteData())!.buffer.asUint8List();
        final b = (await expected.toByteData())!.buffer.asUint8List();
        actual.dispose();
        expected.dispose();
        var sum = 0;
        var differentPixels = 0;
        for (var i = 0; i < a.length; i += 4) {
          var different = false;
          for (var channel = i; channel < i + 4; channel++) {
            final delta = (a[channel] - b[channel]).abs();
            sum += delta;
            different |= delta > 32;
          }
          if (different) differentPixels++;
        }
        // Allow edge antialiasing and small coordinate differences between the
        // provider's PNG and SVG exports. Compare premultiplied RGBA, including
        // alpha so missing outlines and shadows remain visible to the test.
        // At 1x the provider's 48/49px icons differ between PNG and SVG
        // exports. For example the original focused circle SVG itself differs
        // by 5.28 channel levels on average from its PNG at this size.
        final smallIcon = density.key == '1x' && entry.key.startsWith('icon/');
        expect(
          sum / a.length,
          lessThan(smallIcon ? 6.5 : 4),
          reason: reference.path,
        );
        expect(
          differentPixels / (a.length / 4),
          lessThan(smallIcon ? .095 : .065),
          reason: reference.path,
        );
      }
      info.picture.dispose();
    }
    expect(drawings, hasLength(384));
    expect(referenceCount, 1032);
  }, timeout: const Timeout(Duration(minutes: 3)));
}
