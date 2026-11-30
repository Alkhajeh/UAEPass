using System.Net;
using System.Text;
using System.Xml.Linq;
using Alkhajeh.UaePass.Server;

namespace Alkhajeh.UaePass.Server.Tests;

public sealed class SigningValidationTests
{
    private static readonly Uri Origin = new("https://stg-id.uaepass.ae");
    private static readonly UaePassSigningValidationConfig Config = new(UaePassEnvironment.Staging, "client<&", "secret>text");
    private static readonly byte[] Pdf = "%PDF-1.7 signed fixture"u8.ToArray();
    private static readonly byte[] Updated = "%PDF-1.7 updated fixture"u8.ToArray();
    private const string Soap = "http://schemas.xmlsoap.org/soap/envelope/";
    private const string Dss = "http://www.docs.oasis-open.org/dss/2004/06/oasis-dss-1.0-core-schema-wd-27.xsd";
    private const string Css = "http://www.safelayer.com/TWS";
    private const string Subject = "CN=Fixture,C=AE";
    private const string Format = "urn:oasis:names:tc:SAML:1.1:nameid-format:X509SubjectName";
    private const string Major = "urn:oasis:names:tc:dss:1.0:resultmajor:Success";
    private const string Minor = "urn:oasis:names:tc:dss:1.0:resultminor:ValidSignature_OnAllDocuments";
    private const string VerifyPolicy = "urn:uae:tws:verification:policy:digitalid";
    private const string ValidatePolicy = "urn:uae:tws:validation:policy:digitalid";

    private static string Envelope(string body) => $"""
        <s:Envelope xmlns:s="{Soap}" xmlns:d="{Dss}" xmlns:c="{Css}">
          <s:Body>{body}</s:Body>
        </s:Envelope>
        """;
    private static string Response(string outputs, string major = Major, string minor = Minor) => Envelope($"""
        <d:VerifyResponse>
          <d:Result><d:ResultMajor>{major}</d:ResultMajor><d:ResultMinor>{minor}</d:ResultMinor></d:Result>
          <d:OptionalOutputs>{outputs}</d:OptionalOutputs>
        </d:VerifyResponse>
        """);
    private static string Update(string? base64 = null) => Response($"""
        <d:DocumentWithSignature><d:XMLData><d:Base64Data MimeType="application/pdf">
        {base64 ?? Convert.ToBase64String(Updated)}
        </d:Base64Data></d:XMLData></d:DocumentWithSignature>
        """);
    private static string Verification(string? identity = Subject, string field = "Sign1") => Response($"""
        <c:VerifyingPolicy><c:Identifier>{VerifyPolicy}</c:Identifier></c:VerifyingPolicy>
        <c:ValidationPolicy><c:Identifier>{ValidatePolicy}</c:Identifier></c:ValidationPolicy>
        <c:NumberPdfSignatures>1</c:NumberPdfSignatures>
        <c:PdfFieldLabel>{field}</c:PdfFieldLabel>
        {(identity is null ? "" : $"<d:SignerIdentity Format=\"{Format}\">{identity}</d:SignerIdentity>")}
        """);

    private static HttpResponseMessage Xml(string xml, string type = "text/xml") =>
        new(HttpStatusCode.OK) { Content = new StringContent(xml, Encoding.UTF8, type) };

    [Fact]
    public async Task FinalizationVerifiesUpdatedBytesAndPreservesEscapedFieldsAndCredentials()
    {
        var sent = new List<(Uri? Uri, string Action, string Auth, XDocument Body)>();
        using var http = new HttpClient(new SigningHandler(async (req, ct) =>
        {
            var body = XDocument.Parse(await req.Content!.ReadAsStringAsync(ct), LoadOptions.PreserveWhitespace);
            var action = req.Headers.GetValues("SOAPAction").Single();
            sent.Add((req.RequestUri, action, req.Headers.GetValues("TwsAuthN").Single(), body));
            return Xml(action == "Update" ? Update() : Verification(field: "A&amp;B"));
        }));
        var validation = new UaePassSigningValidationClient(Config, new(Origin, http));
        string? subject = null;
        var finalized = await validation.FinalizeSignedPdfAsync(Pdf, new("A&B", (name, _) =>
        {
            subject = name;
            return ValueTask.FromResult(true);
        }));
        Assert.Equal(Updated, finalized.Pdf);
        Assert.Equal(Subject, subject);
        string matchedSubject = finalized.Signature.SignerSubject;
        Assert.Equal(Subject, matchedSubject);
        Assert.Equal("A&B", finalized.Signature.SignatureFieldName);
        Assert.DoesNotContain(Subject, finalized.ToString());
        Assert.Equal(new[] { "Update", "Verify" }, sent.Select(s => s.Action));
        XNamespace security = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd";
        foreach (var message in sent)
        {
            Assert.Equal(new Uri(Origin, "/trustedx-gw/SoapGateway"), message.Uri);
            Assert.Equal("urn:safelayer:tws:policies:authentication:oauth:clients", message.Auth);
            Assert.Equal(Config.ClientId, message.Body.Descendants(security + "Username").Single().Value);
            Assert.Equal(Config.ClientSecret, message.Body.Descendants(security + "Password").Single().Value);
            Assert.Equal(Convert.ToBase64String(message.Action == "Update" ? Pdf : Updated),
                message.Body.Descendants(XName.Get("Base64Data", Dss)).Single().Value);
        }
        Assert.Equal("A&B", sent[0].Body.Descendants(XName.Get("PdfFieldLabel", Css)).Single().Value);
        Assert.Equal("true", (string?)sent[1].Body.Descendants(XName.Get("ReturnSignerIdentity", Css)).Single().Attribute("binary"));
    }

    [Theory]
    [InlineData("policy", "verification_failed")]
    [InlineData("count", "verification_failed")]
    [InlineData("result", "verification_failed")]
    [InlineData("declined", "rejected")]
    [InlineData("fault", "rejected")]
    [InlineData("namespace", "invalid_response")]
    [InlineData("identity", "invalid_response")]
    [InlineData("field", "invalid_response")]
    [InlineData("blankIdentity", "invalid_response")]
    [InlineData("ambiguous", "invalid_response")]
    [InlineData("structure", "invalid_response")]
    [InlineData("xml", "invalid_response")]
    [InlineData("media", "invalid_response")]
    [InlineData("size", "invalid_response")]
    public async Task VerificationRequiresValidPoliciesAndEvidence(string scenario, string expectedCode)
    {
        var body = Verification();
        var xml = scenario switch
        {
            "policy" => body.Replace(ValidatePolicy, "other-policy"),
            "count" => body.Replace(">1<", ">2<"),
            "result" => body.Replace(Minor, "Invalid"),
            "declined" => body.Replace(Major, "Rejected"),
            "fault" => Envelope("<s:Fault/>"),
            "namespace" => body.Replace(Dss, "urn:example:other"),
            "identity" => body.Replace(Format, "unrecognized"),
            "field" => body.Replace("Sign1", ""),
            "blankIdentity" => body.Replace(Subject, "\ufeff"),
            "ambiguous" => body.Replace("<c:PdfFieldLabel>", "<c:PdfFieldLabel>Other</c:PdfFieldLabel><c:PdfFieldLabel>"),
            "structure" => body.Replace("Sign1", "<c:Other>Sign1</c:Other>"),
            "xml" => body[..^2],
            _ => body
        };
        using var http = new HttpClient(new SigningHandler((_, _) =>
        {
            var response = Xml(xml, scenario == "media" ? "text/plain" : "application/soap+xml");
            if (scenario == "size") response.Content.Headers.ContentLength = 128 * 1024 + 1;
            return Task.FromResult(response);
        }));
        var client = new UaePassSigningValidationClient(Config, new(Origin, http));
        var error = await Assert.ThrowsAsync<UaePassSigningValidationException>(() => client.VerifySignedPdfAsync(Pdf));
        Assert.Equal((expectedCode, "verify", (int?)200), (error.Code, error.Operation, error.Status));
        Assert.DoesNotContain(Subject, error.ToString());
    }

    [Theory]
    [InlineData("missing", "signer_unverified", "match_signer", false)]
    [InlineData("field", "verification_failed", "verify", false)]
    [InlineData("mismatch", "signer_unverified", "match_signer", true)]
    [InlineData("throws", "signer_match_failed", "match_signer", true)]
    public async Task FinalizationRejectsMissingOrMismatchedEvidence(string scenario, string code, string operation, bool matcherRuns)
    {
        int calls = 0;
        string xml = Verification(scenario == "missing" ? null : Subject, scenario == "field" ? "Other" : "Sign1");
        using var http = new HttpClient(new SigningHandler((_, _) => Task.FromResult(Xml(++calls == 1 ? Update() : xml))));
        var client = new UaePassSigningValidationClient(Config, new(Origin, http));
        bool matched = false;
        var options = new UaePassFinalizeSignedPdfOptions("Sign1", (_, _) =>
        {
            matched = true;
            if (scenario == "throws") throw new InvalidOperationException("sensitive");
            return ValueTask.FromResult(false);
        });
        var error = await Assert.ThrowsAsync<UaePassSigningValidationException>(() => client.FinalizeSignedPdfAsync(Pdf, options));
        Assert.Equal((code, operation), (error.Code, error.Operation));
        Assert.Null(error.Status);
        Assert.Equal(matcherRuns, matched);
        Assert.DoesNotContain("sensitive", error.ToString());
    }

    [Fact]
    public async Task VerifyingWithoutSignerIsSupportedForStandaloneVerification()
    {
        using var http = new HttpClient(new SigningHandler((_, _) => Task.FromResult(Xml(Verification(null)))));
        var client = new UaePassSigningValidationClient(Config, new(Origin, http));
        Assert.Null((await client.VerifySignedPdfAsync(Pdf)).SignerSubject);
    }

    [Theory]
    [InlineData("encoding")]
    [InlineData("document")]
    [InlineData("mime")]
    [InlineData("structure")]
    [InlineData("size")]
    public async Task LtvValidatesReturnedDocument(string scenario)
    {
        string xml = scenario switch
        {
            "encoding" => Update("JVBERi1="), // Noncanonical trailing bits for %PDF-
            "document" => Update(Convert.ToBase64String("unrelated"u8)),
            "mime" => Update().Replace("application/pdf", "text/plain"),
            "structure" => Update().Replace("d:XMLData", "c:XMLData"),
            _ => Update()
        };
        using var http = new HttpClient(new SigningHandler((_, _) =>
        {
            var response = Xml(xml);
            if (scenario == "size") response.Content.Headers.ContentLength = 48 * 1024 * 1024 + 1;
            return Task.FromResult(response);
        }));
        var client = new UaePassSigningValidationClient(Config, new(Origin, http));
        var error = await Assert.ThrowsAsync<UaePassSigningValidationException>(() => client.ApplyLongTermValidationAsync(Pdf, "Sign1"));
        Assert.Equal(("invalid_response", "ltv", (int?)200), (error.Code, error.Operation, error.Status));
    }

    [Theory]
    [InlineData(302, "invalid_response")]
    [InlineData(400, "rejected")]
    [InlineData(401, "invalid_client")]
    [InlineData(429, "unavailable")]
    [InlineData(500, "unavailable")]
    public async Task MapsGatewayStatusWithoutExposingResponse(int status, string code)
    {
        int calls = 0;
        using var http = new HttpClient(new SigningHandler((_, _) =>
        {
            calls++;
            return Task.FromResult(new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(Config.ClientSecret) });
        }));
        var client = new UaePassSigningValidationClient(Config, new(Origin, http));
        var error = await Assert.ThrowsAsync<UaePassSigningValidationException>(() => client.VerifySignedPdfAsync(Pdf));
        Assert.Equal(code, error.Code);
        Assert.Equal(status, error.Status);
        Assert.Equal(1, calls);
        Assert.DoesNotContain(Config.ClientSecret, error.ToString());
    }

    [Fact]
    public async Task ValidatesInputsBeforeSendingToGateway()
    {
        int calls = 0;
        using var http = new HttpClient(new SigningHandler((_, _) => { calls++; throw new InvalidOperationException(); }));
        var transport = new ProviderTransport(Origin, http);
        Assert.Throws<ArgumentException>(() => new UaePassSigningValidationClient(Config with { ClientSecret = "\0" }, transport));
        var client = new UaePassSigningValidationClient(Config, transport);
        await Assert.ThrowsAsync<ArgumentException>(() => client.VerifySignedPdfAsync([]));
        await Assert.ThrowsAsync<ArgumentException>(() => client.ApplyLongTermValidationAsync(Pdf, "\u0000"));
        await Assert.ThrowsAsync<ArgumentNullException>(() => client.FinalizeSignedPdfAsync(Pdf, new("F", null!)));
        var oversized = new byte[36 * 1024 * 1024 + 1];
        Pdf.CopyTo(oversized, 0);
        await Assert.ThrowsAsync<ArgumentException>(() => client.VerifySignedPdfAsync(oversized));
        Assert.Equal(0, calls);
    }
}
