import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_svg/flutter_svg.dart';

/// Loads one drawing from the catalog shared with the React Native SDK.
/// The asset bundle caches the decoded catalog and flutter_svg caches drawings.
class ButtonVectorLoader extends SvgLoader<String> {
  const ButtonVectorLoader(this.bundle, this.variant);

  final AssetBundle bundle;
  final String variant;
  static const _assets = 'packages/uaepass/assets';
  static final _style = RegExp(r'_(?:white|black)_');

  static String assetFor(String variant, {required bool web}) {
    if (!web) return '$_assets/button-vectors.json';
    final family = variant
        .substring(0, variant.indexOf(_style))
        .replaceAll('/', '-');
    return '$_assets/web-buttons/$family.json';
  }

  @override
  Future<String> prepareMessage(BuildContext? context) async {
    final data = await bundle.loadStructuredData<Map<String, dynamic>>(
      assetFor(variant, web: kIsWeb),
      (text) => SynchronousFuture(jsonDecode(text) as Map<String, dynamic>),
    );
    final drawing = data['drawings'][data['variants'][variant]] as List;
    final fragments = data['fragments'] as List;
    return (drawing[2] as List)
        .cast<int>()
        .map((index) => fragments[index])
        .join();
  }

  @override
  bool get provideSvgInIsolate => false;

  @override
  String provideSvg(String? message) => message!;

  @override
  int get hashCode => Object.hash(bundle, variant);

  @override
  bool operator ==(Object other) =>
      other is ButtonVectorLoader &&
      bundle == other.bundle &&
      variant == other.variant;
}
