using System.Xml;

namespace Alkhajeh.UaePass.Server;

public sealed record UaePassSigningConfig(UaePassEnvironment Environment, string ClientId, string ClientSecret,
    string FinishCallbackUrl, int MaxUploadPdfBytes = 10 * 1024 * 1024)
{
    public override string ToString() => nameof(UaePassSigningConfig);
}

public sealed record UaePassSigningValidationConfig(UaePassEnvironment Environment, string ClientId, string ClientSecret)
{
    public override string ToString() => nameof(UaePassSigningValidationConfig);
}

public enum UaePassSignatureLevel { Qualified, Advanced }
public enum UaePassSignatureAppearance { DateTimeOnly, SignerAndDateTime, Hidden }
public enum UaePassSigningStatus { Finished, Failed, FailedDocuments, Canceled }

public sealed record UaePassSignatureRectangle(double X, double Y, double Width, double Height);

/// <summary>Page is one-based. A null page selects the last page.</summary>
public sealed record UaePassSignatureLocation(long? Page, UaePassSignatureRectangle Rectangle);
public sealed record UaePassSignatureField(string Name, UaePassSignatureLocation? Location = null,
    UaePassSignatureAppearance? Appearance = null);
public sealed record UaePassCreateSigningProcessInput(byte[] Pdf, string Filename, UaePassSignatureField SignatureField,
    string Locale = "en", UaePassSignatureLevel SignatureLevel = UaePassSignatureLevel.Qualified);
public sealed record UaePassSigningProcess(string ProcessId, string DocumentId, string ApprovalUrl);
public sealed record UaePassSigningResult(UaePassSigningStatus Status);

public sealed record UaePassVerifiedPdfSignature(string SignatureFieldName, string? SignerSubject)
{
    public override string ToString() => nameof(UaePassVerifiedPdfSignature);
}

public sealed record UaePassFinalizeSignedPdfOptions(string ExpectedSignatureFieldName,
    Func<string, CancellationToken, ValueTask<bool>> MatchSigner);

/// <summary>Verified signature whose field and signer matched the caller's expectations.</summary>
public sealed record UaePassFinalizedPdfSignature(string SignatureFieldName, string SignerSubject)
{
    public override string ToString() => nameof(UaePassFinalizedPdfSignature);
}

public sealed record UaePassFinalizedPdf(byte[] Pdf, UaePassFinalizedPdfSignature Signature);

public sealed class UaePassSigningException(string code, string operation, int? status = null)
    : UaePassBaseException(code, operation, code switch
    {
        "invalid_client" => "UAE PASS rejected the signing client credentials.",
        "invalid_token" => "UAE PASS rejected the signing access token.",
        "invalid_response" => "UAE PASS returned an unexpected signing response.",
        "rejected" => "UAE PASS rejected the signing request.",
        "timeout" => "The UAE PASS signing request timed out.",
        _ => "The UAE PASS signing service is unavailable."
    }, status);

public sealed class UaePassSigningValidationException(string code, string operation, int? status = null)
    : UaePassBaseException(code, operation, code switch
    {
        "invalid_client" => "UAE PASS rejected the signing validation client credentials.",
        "invalid_response" => "UAE PASS returned an unexpected signing SOAP response.",
        "rejected" => "UAE PASS did not complete the signing SOAP operation.",
        "verification_failed" => "UAE PASS did not verify the requested PDF signature.",
        "signer_unverified" => "The verified signature could not be matched to the expected signer.",
        "signer_match_failed" => "The signer-matching callback could not complete.",
        "timeout" => "The UAE PASS signing SOAP request timed out.",
        _ => "The UAE PASS signing validation service is unavailable."
    }, status);

internal static class SigningInput
{
    internal static bool IsPdf(byte[]? pdf) => pdf.AsSpan().StartsWith("%PDF-"u8);

    internal static bool IsXmlText(string? value)
    {
        if (ProviderText.IsBlank(value)) return false;
        try { XmlConvert.VerifyXmlChars(value); }
        catch (XmlException) { return false; }
        return true;
    }
}
