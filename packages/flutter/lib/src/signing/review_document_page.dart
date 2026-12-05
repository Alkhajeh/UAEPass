import 'dart:typed_data' show BytesBuilder;

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';
import 'package:pdfrx/pdfrx.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../authorization/flow.dart';

const _maxReviewPdfBytes = 32 * 1024 * 1024;
const _documentsPath = '/trustedx-resources/esignsp/v2/ui/documents';

// Route unsupported document links to the review error instead of reloading them in the WebView.
bool isReviewDocumentPath(Uri uri) =>
    uri.path == _documentsPath || uri.path.startsWith('$_documentsPath/');

Future<Uint8List> fetchApprovalPdf(
  WebViewController webView,
  Uri link,
  Uri approvalUri,
) async {
  final documentUri = link.removeFragment();
  final query = readUaePassQuery(documentUri);
  final correlation = query?['x_correlation_id'];
  if (!sharesUaePassOrigin(documentUri, approvalUri) ||
      documentUri.authority.contains('@') ||
      documentUri.path != '$_documentsPath/0' ||
      query?.length != 1 ||
      correlation == null ||
      correlation.length != 1 ||
      correlation.single.isEmpty) {
    throw const FormatException('Invalid UAE PASS document link.');
  }
  final client = http.Client();
  try {
    return await (() async {
      final cookies = await WebViewCookieManager().getCookies(
        domain: documentUri,
      );
      final matchingCookies = cookies.where((cookie) {
        final path = cookie.path;
        return documentUri.path == path ||
            documentUri.path.startsWith(path.endsWith('/') ? path : '$path/');
      }).toList()..sort((a, b) => b.path.length.compareTo(a.path.length));
      final userAgent = await webView.getUserAgent();
      final request = http.Request('GET', documentUri)
        ..followRedirects = false
        ..headers.addAll({
          'Accept': 'application/pdf',
          'Referer': approvalUri.toString(),
          'User-Agent': ?userAgent,
          if (matchingCookies.isNotEmpty)
            'Cookie': matchingCookies
                .map((cookie) => '${cookie.name}=${cookie.value}')
                .join('; '),
        });
      final response = await client.send(request);
      final mime = response.headers['content-type']?.split(';').first.trim();
      if (response.statusCode != 200 ||
          mime?.toLowerCase() != 'application/pdf' ||
          (response.contentLength ?? 0) > _maxReviewPdfBytes) {
        throw const FormatException('Invalid UAE PASS PDF response.');
      }
      final bytes = BytesBuilder(copy: false);
      await for (final chunk in response.stream) {
        if (chunk.length > _maxReviewPdfBytes - bytes.length) {
          throw const FormatException(
            'The UAE PASS PDF exceeds the size limit.',
          );
        }
        bytes.add(chunk);
      }
      final pdf = bytes.takeBytes();
      if (pdf.length < 5 || String.fromCharCodes(pdf.take(5)) != '%PDF-') {
        throw const FormatException('Invalid UAE PASS PDF.');
      }
      return pdf;
    })().timeout(const Duration(seconds: 20));
  } finally {
    client.close();
  }
}

class ReviewDocumentPage extends StatefulWidget {
  const ReviewDocumentPage({
    super.key,
    required this.loadDocument,
    required this.language,
  });

  final Future<Uint8List> Function() loadDocument;
  final String language;

  @override
  State<ReviewDocumentPage> createState() => _ReviewDocumentPageState();
}

class _ReviewDocumentPageState extends State<ReviewDocumentPage> {
  static int _nextReviewId = 0;
  late final _sourceName = 'uaepass-review-${_nextReviewId++}';
  late final _document = widget.loadDocument();

  @override
  Widget build(BuildContext context) {
    final ar = widget.language == 'ar';
    final error = Center(
      child: Text(
        ar ? 'تعذّر فتح المستند.' : 'The document could not be opened.',
      ),
    );
    return Scaffold(
      appBar: AppBar(title: Text(ar ? 'مراجعة المستند' : 'Review document')),
      body: SafeArea(
        child: FutureBuilder<Uint8List>(
          future: _document,
          builder: (context, snapshot) {
            if (snapshot.hasError) return error;
            final bytes = snapshot.data;
            if (bytes == null) {
              return const Center(child: CircularProgressIndicator());
            }
            return PdfViewer.data(
              bytes,
              sourceName: _sourceName,
              params: PdfViewerParams(
                errorBannerBuilder: (_, _, _, _) => error,
              ),
            );
          },
        ),
      ),
    );
  }
}
