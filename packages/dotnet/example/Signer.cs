using System.Text;
using System.Text.RegularExpressions;

namespace UaePass.Demo;

internal sealed record Signer(string? Uuid, string? Idn, string? UserType)
{
    public bool Eligible(string level) =>
        (UserType == "SOP3" || (UserType == "SOP2" && level == "advanced"))
        && !string.IsNullOrWhiteSpace(Uuid) && Normalize(Idn) is not null;

    private static string? Normalize(string? idn) =>
        idn is not null && Regex.IsMatch(idn, @"\A(?:784[0-9]{12}|784-[0-9]{4}-[0-9]{7}-[0-9])\z")
            ? idn.Replace("-", "") : null;

    // The staging sample binds the signed-in Emirates ID to exactly one certificate
    // serialNumber attribute. A production host uses its provider-approved mapping.
    public bool Matches(string subject)
    {
        string? expected = Normalize(Idn);
        if (expected is null) return false;
        string? serial = null;
        int start = 0;
        for (int index = 0; index <= subject.Length; index++)
        {
            if (index < subject.Length)
            {
                char c = subject[index];
                if (c == '\\') { index++; continue; }
                if (c is '"' or ';') return false;
                if (c is not (',' or '+')) continue;
            }
            string attribute = subject[start..index].Trim();
            int separator = attribute.IndexOf('=');
            if (separator <= 0) return false;
            string name = attribute[..separator].Trim().ToLowerInvariant();
            if (!Regex.IsMatch(name, @"\A[a-z0-9][a-z0-9.-]*\z")) return false;
            if (name is "serialnumber" or "2.5.4.5" or "oid.2.5.4.5")
            {
                if (serial is not null) return false;
                serial = attribute[(separator + 1)..].Trim();
            }
            start = index + 1;
        }
        if (start != subject.Length + 1 || serial is null) return false;
        if (serial.StartsWith('#'))
        {
            if (!Regex.IsMatch(serial, @"\A#(?:[A-Fa-f0-9]{2}){2,20}\z")) return false;
            byte[] der = Convert.FromHexString(serial[1..]);
            if (der[0] != 0x13 || der[1] != der.Length - 2) return false;
            serial = Encoding.Latin1.GetString(der.AsSpan(2));
        }
        return expected == Normalize(serial);
    }
}
