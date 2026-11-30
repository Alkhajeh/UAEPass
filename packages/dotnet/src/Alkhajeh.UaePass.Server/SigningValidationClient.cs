using System.Text;
using System.Xml;
using System.Xml.Linq;

namespace Alkhajeh.UaePass.Server;

public sealed class UaePassSigningValidationClient
{
    private static readonly XNamespace Soap = "http://schemas.xmlsoap.org/soap/envelope/";
    private static readonly XNamespace Dss = "http://www.docs.oasis-open.org/dss/2004/06/oasis-dss-1.0-core-schema-wd-27.xsd";
    private static readonly XNamespace Css = "http://www.safelayer.com/TWS";
    private const string Security = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd";
    private const string PasswordType = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordText";
    private const string SubjectFormat = "urn:oasis:names:tc:SAML:1.1:nameid-format:X509SubjectName";
    private const int MaxLtvResponse = 48 * 1024 * 1024;
    private const int MaxVerifyResponse = 128 * 1024;
    private const int MaxPdf = MaxLtvResponse / 4 * 3;
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);
    private readonly UaePassSigningValidationConfig config;
    private readonly ProviderTransport transport;

    public UaePassSigningValidationClient(UaePassSigningValidationConfig config)
        : this(config, ProviderTransport.For((config ?? throw new ArgumentNullException(nameof(config))).Environment)) { }

    internal UaePassSigningValidationClient(UaePassSigningValidationConfig config, ProviderTransport transport)
    {
        if (!SigningInput.IsXmlText(config.ClientId) || !SigningInput.IsXmlText(config.ClientSecret))
            throw new ArgumentException("Provide UAE PASS SOAP credentials.");
        this.config = config;
        this.transport = transport;
    }

    // Encode CR explicitly so XML newline normalization preserves registered credential and field text.
    private static string Escape(string value) => System.Security.SecurityElement.Escape(value)!.Replace("\r", "&#13;");

    private async Task<T> SendAsync<T>(string operation, byte[] pdf, string optionalInputs,
        Func<XElement, int, T> parse, CancellationToken cancellationToken)
    {
        if (!SigningInput.IsPdf(pdf) || pdf.Length > MaxPdf)
            throw new ArgumentException($"Provide signed PDF bytes up to {MaxPdf} bytes.");
        cancellationToken.ThrowIfCancellationRequested();
        bool update = operation == "ltv";
        string profile = update ? "urn:safelayer:tws:dss:1.0:profiles:nonrep:1.0" : "urn:safelayer:tws:dss:1.0:profiles:pdf:1.0:verify";
        var xml = $"""
            <?xml version="1.0" encoding="UTF-8"?>
            <soap:Envelope xmlns:soap="{Soap}" xmlns:wsse="{Security}" xmlns:dss="{Dss}" xmlns:css="{Css}">
              <soap:Header>
                <wsse:Security soap:actor="http://schemas.xmlsoap.org/soap/actor/next" soap:mustUnderstand="1">
                  <wsse:UsernameToken>
                    <wsse:Username>{Escape(config.ClientId)}</wsse:Username>
                    <wsse:Password Type="{PasswordType}">{Escape(config.ClientSecret)}</wsse:Password>
                  </wsse:UsernameToken>
                </wsse:Security>
              </soap:Header>
              <soap:Body>
                <dss:VerifyRequest Profile="{profile}">
                  <dss:OptionalInputs>{optionalInputs}</dss:OptionalInputs>
                  <dss:InputDocuments>
                    <dss:Document><dss:Base64Data MimeType="application/pdf">{Convert.ToBase64String(pdf)}</dss:Base64Data></dss:Document>
                  </dss:InputDocuments>
                </dss:VerifyRequest>
              </soap:Body>
            </soap:Envelope>
            """;
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(transport.Origin, "/trustedx-gw/SoapGateway"));
        request.Content = new StringContent(xml, Encoding.UTF8, "text/xml");
        request.Headers.Add("SOAPAction", update ? "Update" : "Verify");
        request.Headers.Add("TwsAuthN", "urn:safelayer:tws:policies:authentication:oauth:clients");
        return await transport.SendAsync(request, TimeSpan.FromSeconds(60),
            (code, status) => new UaePassSigningValidationException(code, operation, status),
            async (response, ct) =>
            {
                int status = (int)response.StatusCode;
                if (!response.IsSuccessStatusCode)
                    throw new UaePassSigningValidationException(ProviderTransport.ClassifyStatus(status, "invalid_client"), operation, status);
                if (response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant() is not ("application/xml" or "text/xml" or "application/soap+xml"))
                    throw new FormatException();
                int limit = update ? MaxLtvResponse : MaxVerifyResponse;
                var bytes = await ProviderTransport.ReadBytesAsync(response, limit, ct).ConfigureAwait(false);
                var xmlText = StrictUtf8.GetString(bytes.AsSpan().StartsWith(Encoding.UTF8.Preamble) ? bytes.AsSpan(3) : bytes);
                if (xmlText.Contains("<!DOCTYPE", StringComparison.OrdinalIgnoreCase) ||
                    xmlText.Contains("<!ENTITY", StringComparison.OrdinalIgnoreCase)) throw new FormatException();
                using var text = new StringReader(xmlText);
                using var reader = XmlReader.Create(text, new XmlReaderSettings
                {
                    DtdProcessing = DtdProcessing.Prohibit,
                    XmlResolver = null,
                    MaxCharactersInDocument = limit
                });
                var envelope = XDocument.Load(reader, LoadOptions.PreserveWhitespace).Root;
                if (envelope?.Name != Soap + "Envelope") throw new FormatException();
                var payload = Child(envelope, Soap + "Body").Elements().Single();
                if (payload.Name == Soap + "Fault")
                    throw new UaePassSigningValidationException("rejected", operation, status);
                if (payload.Name != Dss + "VerifyResponse" && !(update && payload.Name == Dss + "SignResponse"))
                    throw new FormatException();
                var result = Child(payload, Dss + "Result");
                if (Value(result, Dss + "ResultMajor") != "urn:oasis:names:tc:dss:1.0:resultmajor:Success")
                    throw new UaePassSigningValidationException("rejected", operation, status);
                if (!update && Value(result, Dss + "ResultMinor") != "urn:oasis:names:tc:dss:1.0:resultminor:ValidSignature_OnAllDocuments")
                    throw new UaePassSigningValidationException("verification_failed", operation, status);
                return parse(Child(payload, Dss + "OptionalOutputs"), status);
            }, cancellationToken).ConfigureAwait(false);
    }

    private static XElement Child(XElement parent, XName name) => parent.Elements(name).Single();
    private static string Text(XElement element) => element.HasElements ? throw new FormatException() : element.Value;
    private static string Value(XElement parent, XName name) => ProviderText.Trim(Text(Child(parent, name)));

    private static byte[] UpdatedPdf(XElement outputs, int _)
    {
        var document = Child(outputs, Dss + "DocumentWithSignature");
        var encoded = Child(Child(document, Dss + "XMLData"), Dss + "Base64Data");
        if ((string?)encoded.Attribute("MimeType") != "application/pdf") throw new FormatException();
        string value = Text(encoded);
        byte[] bytes = Convert.FromBase64String(value);
        if (!SigningInput.IsPdf(bytes)) throw new FormatException();
        // Compare against canonical Base64 while ignoring only XML whitespace.
        var canonical = Convert.ToBase64String(bytes);
        int index = 0;
        foreach (var c in value)
        {
            if (c is '\t' or '\r' or '\n' or ' ') continue;
            if (index == canonical.Length || c != canonical[index++]) throw new FormatException();
        }
        if (index != canonical.Length) throw new FormatException();
        return bytes;
    }

    private static UaePassVerifiedPdfSignature VerifiedSignature(XElement outputs, int status)
    {
        if (Value(Child(outputs, Css + "VerifyingPolicy"), Css + "Identifier") != "urn:uae:tws:verification:policy:digitalid" ||
            Value(Child(outputs, Css + "ValidationPolicy"), Css + "Identifier") != "urn:uae:tws:validation:policy:digitalid" ||
            Value(outputs, Css + "NumberPdfSignatures") != "1")
            throw new UaePassSigningValidationException("verification_failed", "verify", status);
        string field = Text(Child(outputs, Css + "PdfFieldLabel"));
        if (!SigningInput.IsXmlText(field)) throw new FormatException();
        var identity = outputs.Elements(Dss + "SignerIdentity").SingleOrDefault();
        if (identity is null) return new(field, null);
        var subject = ProviderText.Trim(Text(identity));
        if ((string?)identity.Attribute("Format") != SubjectFormat || subject.Length == 0) throw new FormatException();
        return new(field, subject);
    }

    public Task<byte[]> ApplyLongTermValidationAsync(byte[] pdf, string signatureFieldName, CancellationToken cancellationToken = default)
    {
        if (!SigningInput.IsXmlText(signatureFieldName)) throw new ArgumentException("Provide the PDF signature field name.");
        string inputs = $"""
            <dss:ReturnUpdatedSignature Type="urn:oasis:names:tc:dss:1.0:profiles:XAdES:forms:ES-A"/>
            <css:PdfFieldLabel>{Escape(signatureFieldName)}</css:PdfFieldLabel>
            """;
        return SendAsync("ltv", pdf, inputs, UpdatedPdf, cancellationToken);
    }

    public Task<UaePassVerifiedPdfSignature> VerifySignedPdfAsync(byte[] pdf, CancellationToken cancellationToken = default) =>
        SendAsync("verify", pdf, "<css:ReturnSignerIdentity binary=\"true\"/>", VerifiedSignature, cancellationToken);

    public async Task<UaePassFinalizedPdf> FinalizeSignedPdfAsync(byte[] pdf, UaePassFinalizeSignedPdfOptions options,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(options.MatchSigner);
        var updated = await ApplyLongTermValidationAsync(pdf, options.ExpectedSignatureFieldName, cancellationToken).ConfigureAwait(false);
        var signature = await VerifySignedPdfAsync(updated, cancellationToken).ConfigureAwait(false);
        if (signature.SignatureFieldName != options.ExpectedSignatureFieldName)
            throw new UaePassSigningValidationException("verification_failed", "verify");
        if (signature.SignerSubject is null)
            throw new UaePassSigningValidationException("signer_unverified", "match_signer");
        bool matched;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            matched = await options.MatchSigner(signature.SignerSubject, cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception)
        {
            throw new UaePassSigningValidationException("signer_match_failed", "match_signer");
        }
        if (!matched) throw new UaePassSigningValidationException("signer_unverified", "match_signer");
        return new(updated, new UaePassFinalizedPdfSignature(signature.SignatureFieldName, signature.SignerSubject));
    }
}
