using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace Alkhajeh.UaePass.Server;

internal static class SigningProcess
{
    internal const string Api = "/trustedx-resources/esignsp/v2";
    internal const string Documents = Api + "/documents";
    internal const string Processes = Api + "/signer_processes";

    internal static bool IsId(string? value) =>
        !string.IsNullOrEmpty(value) && value.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-');

    internal static IEnumerable<KeyValuePair<string, string>> Query(Uri uri)
    {
        var query = uri.Query;
        if (query.Length < 2) yield break;
        foreach (var item in query[1..].Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var pair = item.Split('=', 2);
            yield return new(WebUtility.UrlDecode(pair[0]), pair.Length == 2 ? WebUtility.UrlDecode(pair[1]) : "");
        }
    }

    internal static MultipartFormDataContent Form(UaePassCreateSigningProcessInput input, UaePassSigningConfig config)
    {
        ArgumentNullException.ThrowIfNull(input);
        if (!SigningInput.IsPdf(input.Pdf) || input.Pdf.Length > config.MaxUploadPdfBytes)
            throw new ArgumentException("Provide a PDF within the configured upload limit.");
        if (ProviderText.IsBlank(input.Filename) || input.Filename.Any(c => c < ' ' || c is '\u007f' or '/' or '\\'))
            throw new ArgumentException("Provide a valid document filename.");
        if (input.SignatureField is not { } field || !SigningInput.IsXmlText(field.Name) ||
            field.Name.Any(c => c < ' ' || c == '\u007f'))
            throw new ArgumentException("Provide a valid signature field name.");
        var level = input.SignatureLevel switch
        {
            UaePassSignatureLevel.Qualified => "qualified",
            UaePassSignatureLevel.Advanced => "advanced",
            _ => throw new ArgumentException("Choose a supported signature level.")
        };
        var locale = input.Locale switch
        {
            "en" => "en_US",
            "ar" => "ar_AE",
            _ => throw new ArgumentException("Choose a supported signing locale.")
        };
        var signatureField = new Dictionary<string, object> { ["name"] = field.Name };
        if (field.Location is { } location)
        {
            var r = location.Rectangle;
            if (location.Page is <= 0 or > 9_007_199_254_740_991 || r is null || !double.IsFinite(r.X) || !double.IsFinite(r.Y) ||
                !double.IsFinite(r.Width) || !double.IsFinite(r.Height) || r.Width <= 0 || r.Height <= 0)
                throw new ArgumentException("Provide a valid signature page and rectangle.");
            signatureField["location"] = new
            {
                page = new { number = location.Page?.ToString(CultureInfo.InvariantCulture) ?? "last" },
                rectangle = new { x = r.X, y = r.Y, width = r.Width, height = r.Height }
            };
        }
        if (field.Appearance is { } appearance)
        {
            var date = new { type = "date", title = "Signature Date: " };
            var subject = new { type = "subject", title = "Signer Name: " };
            signatureField["appearance"] = appearance switch
            {
                UaePassSignatureAppearance.DateTimeOnly => new { signature_details = new { details = new[] { date } } },
                UaePassSignatureAppearance.SignerAndDateTime => new { signature_details = new { details = new[] { subject, date } } },
                UaePassSignatureAppearance.Hidden => new { },
                _ => throw new ArgumentException("Choose a supported signature appearance.")
            };
        }

        var process = JsonSerializer.SerializeToUtf8Bytes(new
        {
            process_type = "urn:safelayer:eidas:processes:document:sign:esigp",
            labels = new[] { new[] { "digitalid", "server", level } },
            signer = new
            {
                signature_policy_id = "urn:safelayer:eidas:policies:sign:document:pdf",
                parameters = new { type = "pades-baseline", signature_field = signatureField }
            },
            ui_locales = new[] { locale },
            finish_callback_url = config.FinishCallbackUrl,
            views = new { document_agreement = new { skip_server_id = "false" } },
            timestamp = new { provider_id = "urn:uae:tws:generation:policy:digitalid" }
        });
        var form = new MultipartFormDataContent { HeaderEncodingSelector = (_, _) => Encoding.UTF8 };
        form.Add(new ByteArrayContent(process), "\"process\"");
        // Keep the reviewed bytes stable while the service token and upload are in flight.
        var document = new ByteArrayContent(input.Pdf.ToArray());
        document.Headers.ContentType = new MediaTypeHeaderValue("application/pdf");
        var filename = input.Filename.Replace("\"", "%22", StringComparison.Ordinal);
        document.Headers.TryAddWithoutValidation("Content-Disposition", $"form-data; name=\"document\"; filename=\"{filename}\"");
        form.Add(document);
        return form;
    }

    internal static UaePassSigningProcess Parse(JsonElement json, Uri origin)
    {
        var id = json.GetProperty("id").GetString();
        if (!IsId(id)) throw new FormatException();
        var tasks = json.GetProperty("tasks").GetProperty("pending").EnumerateArray();
        var task = tasks.Single(t => t.ValueKind == JsonValueKind.Object &&
            t.TryGetProperty("type", out var type) && type.ValueKind == JsonValueKind.String && type.GetString() == "UserBrowserTask");
        var approval = ProviderUrl(task.GetProperty("url"), origin);
        if (approval.AbsolutePath != Api + "/ui" ||
            Query(approval).Where(q => q.Key == "signerProcessId").Single().Value != id)
            throw new FormatException();

        var document = json.GetProperty("documents").EnumerateArray().Single();
        var ids = new List<string?>();
        if (document.TryGetProperty("id", out var documentId)) ids.Add(documentId.GetString());
        foreach (var name in new[] { "url", "content" })
        {
            if (!document.TryGetProperty(name, out var value)) continue;
            var url = ProviderUrl(value, origin);
            var path = url.AbsolutePath;
            if (url.Query.Length > 1 || !path.StartsWith(Documents + "/", StringComparison.Ordinal))
                throw new FormatException();
            var reference = path[(Documents.Length + 1)..];
            if (name == "content")
            {
                if (!reference.EndsWith("/content", StringComparison.Ordinal)) throw new FormatException();
                reference = reference[..^"/content".Length];
            }
            ids.Add(reference);
        }
        if (ids.Count == 0 || !IsId(ids[0]) || ids.Any(value => value != ids[0])) throw new FormatException();
        return new(id!, ids[0]!, approval.AbsoluteUri);
    }

    private static Uri ProviderUrl(JsonElement element, Uri origin)
    {
        var value = element.GetString();
        if (value is null || value.Any(c => ProviderText.IsWhiteSpace(c) || c < ' ' || c is '\u007f' or '#' or '\\') ||
            !Uri.TryCreate(value, UriKind.Absolute, out var url) || url.UserInfo.Length != 0 ||
            url.GetLeftPart(UriPartial.Authority) != origin.GetLeftPart(UriPartial.Authority))
            throw new FormatException();
        return url;
    }
}
