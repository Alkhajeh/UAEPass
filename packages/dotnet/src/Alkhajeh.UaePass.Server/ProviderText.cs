namespace Alkhajeh.UaePass.Server;

internal static class ProviderText
{
    // Match the ECMAScript whitespace used by the provider contract, including the BOM.
    private const string WhiteSpace = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
    internal static bool IsWhiteSpace(char value) => WhiteSpace.Contains(value);
    internal static bool IsBlank([System.Diagnostics.CodeAnalysis.NotNullWhen(false)] string? value) => value.AsSpan().Trim(WhiteSpace).IsEmpty;
    internal static string Trim(string value) => value.AsSpan().Trim(WhiteSpace).ToString();

    private static readonly char[] Separators = WhiteSpace.ToCharArray();
    internal static string[] SplitScopes(string value) => value.Split(Separators, StringSplitOptions.RemoveEmptyEntries);
}
