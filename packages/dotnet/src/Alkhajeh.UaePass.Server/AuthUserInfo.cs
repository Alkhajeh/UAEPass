using System.Collections.Frozen;
using System.Text.Json;

namespace Alkhajeh.UaePass.Server;

public static class UaePassUserType
{
    public const string SOP1 = "SOP1", SOP2 = "SOP2", SOP3 = "SOP3";
}

public static class UaePassProfileType
{
    public const string CitizenOrResident = "1", Visitor = "2";
}

public static class UaePassGender
{
    public const string Male = "Male", Female = "Female";
}

/// <summary>A validated provider profile. Claims preserves the case of all keys, including extension claims.</summary>
public sealed class UaePassUserInfo
{
    private static readonly FrozenSet<string> StringFields = new[]
    {
        "uuid", "sub", "userType", "profileType", "unifiedID", "unifiedId", "fullnameEN", "fullnameAR",
        "firstnameEN", "firstnameAR", "lastnameEN", "lastnameAR", "titleEN", "titleAR", "gender",
        "nationalityEN", "nationalityAR", "email", "mobile", "idn", "idType", "spuuid", "acr"
    }.ToFrozenSet(StringComparer.Ordinal);

    private UaePassUserInfo(IReadOnlyDictionary<string, JsonElement> claims, IReadOnlyList<string>? amr)
    {
        Claims = claims;
        Amr = amr;
    }

    public IReadOnlyDictionary<string, JsonElement> Claims { get; }
    public IReadOnlyList<string>? Amr { get; }
    public string? Uuid => GetString("uuid");
    public string? Sub => GetString("sub");
    public string? UserType => GetString("userType");
    public string? ProfileType => GetString("profileType");
    /// <summary>The provider's unifiedID claim.</summary>
    public string? UnifiedId => GetString("unifiedID");
    /// <summary>The provider's alternate unifiedId claim, retained independently if both keys occur.</summary>
    public string? AlternateUnifiedId => GetString("unifiedId");
    public string? FullNameEn => GetString("fullnameEN");
    public string? FullNameAr => GetString("fullnameAR");
    public string? FirstNameEn => GetString("firstnameEN");
    public string? FirstNameAr => GetString("firstnameAR");
    public string? LastNameEn => GetString("lastnameEN");
    public string? LastNameAr => GetString("lastnameAR");
    public string? TitleEn => GetString("titleEN");
    public string? TitleAr => GetString("titleAR");
    public string? Gender => GetString("gender");
    public string? NationalityEn => GetString("nationalityEN");
    public string? NationalityAr => GetString("nationalityAR");
    public string? Email => GetString("email");
    public string? Mobile => GetString("mobile");
    public string? Idn => GetString("idn");
    public string? IdType => GetString("idType");
    public string? SpUuid => GetString("spuuid");
    public string? Acr => GetString("acr");

    private string? GetString(string key) => Claims.TryGetValue(key, out var value) ? value.GetString() : null;

    internal static UaePassUserInfo Parse(JsonElement data)
    {
        if (data.ValueKind != JsonValueKind.Object) throw new InvalidDataException();
        var claims = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        // JSON.parse in the reference SDK retains the last occurrence of each property.
        foreach (var property in data.EnumerateObject())
            claims[property.Name] = property.Value;

        foreach (var name in StringFields)
        {
            if (!claims.TryGetValue(name, out var value)) continue;
            if (value.ValueKind == JsonValueKind.Null ||
                (name is "uuid" or "sub" && value.ValueKind == JsonValueKind.String && ProviderText.IsBlank(value.GetString())))
                claims.Remove(name);
            else if (value.ValueKind != JsonValueKind.String)
                throw new InvalidDataException();
        }
        if (!claims.ContainsKey("uuid") && !claims.ContainsKey("sub")) throw new InvalidDataException();

        IReadOnlyList<string>? amr = null;
        if (claims.TryGetValue("amr", out var methods))
        {
            if (methods.ValueKind == JsonValueKind.Null) claims.Remove("amr");
            else
            {
                if (methods.ValueKind != JsonValueKind.Array) throw new InvalidDataException();
                var entries = new List<string>();
                foreach (var item in methods.EnumerateArray())
                {
                    if (item.ValueKind != JsonValueKind.String) throw new InvalidDataException();
                    entries.Add(item.GetString()!);
                }
                amr = entries.AsReadOnly();
            }
        }
        return new UaePassUserInfo(claims.ToFrozenDictionary(StringComparer.Ordinal), amr);
    }
}
