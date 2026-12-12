using System.Text.RegularExpressions;

namespace Alkhajeh.UaePass.Server;

/// <summary>Requires a dedicated UAE PASS registration that enforces facial confirmation.</summary>
public sealed class UaePassFaceVerificationClient
{
    private readonly UaePassClient _client;

    public UaePassFaceVerificationClient(UaePassConfig config)
        : this(config, ProviderTransport.For((config ?? throw new ArgumentNullException(nameof(config))).Environment)) { }

    internal UaePassFaceVerificationClient(UaePassConfig config, ProviderTransport transport)
    {
        _client = new UaePassClient(config, transport);
        if (string.Equals(config.ClientId.Trim(), "sandbox_stage", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Provide dedicated UAE PASS face verification credentials.", nameof(config));
    }

    /// <summary>Exchange a face grant once and compare it with the signed-in user's server-held IDN.</summary>
    public async Task VerifyAsync(string code, string expectedIdn, CancellationToken cancellationToken = default)
    {
        string expected = Normalize(expectedIdn)
            ?? throw new ArgumentException("Provide a valid expected Emirates ID.", nameof(expectedIdn));
        var profile = await _client.GetUserInfoFromCodeAsync(code, cancellationToken).ConfigureAwait(false);
        if (string.IsNullOrEmpty(profile.Idn)) throw new UaePassException("missing_idn", "userinfo");
        string actual = Normalize(profile.Idn) ?? throw new UaePassException("invalid_idn", "userinfo");
        if (actual != expected) throw new UaePassException("identity_mismatch", "userinfo");
    }

    private static string? Normalize(string? value) =>
        value is not null && Regex.IsMatch(value, @"\A784(?:[0-9]{12}|-[0-9]{4}-[0-9]{7}-[0-9])\z")
            ? value.Replace("-", "") : null;
}
