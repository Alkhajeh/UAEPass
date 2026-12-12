using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace Alkhajeh.UaePass.Server;

public sealed record UaePassConfig(
    UaePassEnvironment Environment, string ClientId, string ClientSecret, string RedirectUri)
{
    public override string ToString() => nameof(UaePassConfig);
}

public sealed record UaePassToken(string AccessToken, long ExpiresInSeconds, IReadOnlyList<string>? Scopes)
{
    public override string ToString() => nameof(UaePassToken);
}

public sealed class UaePassException : UaePassBaseException
{
    public UaePassException(string code, string operation, int? status = null)
        : base(code, operation, code switch
        {
            "missing_idn" => "UAE PASS did not return an Emirates ID.",
            "invalid_idn" => "UAE PASS returned an invalid Emirates ID.",
            "identity_mismatch" => "The verified identity does not match the signed-in user.",
            "invalid_grant" => "UAE PASS rejected the authorization code.",
            "redirect_mismatch" => "UAE PASS rejected the registered redirect URI.",
            "invalid_client" => "UAE PASS rejected the server credentials.",
            "rejected" => "UAE PASS rejected the request.",
            "unavailable" => "UAE PASS is unavailable.",
            "timeout" => "The UAE PASS request timed out.",
            _ => "UAE PASS returned an unexpected response."
        }, status)
    { }
}

public sealed class UaePassClient
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);
    private readonly ProviderTransport _transport;
    private readonly AuthenticationHeaderValue _credentials;
    private readonly string _redirectUri;

    public UaePassClient(UaePassConfig config)
        : this(config, ProviderTransport.For((config ?? throw new ArgumentNullException(nameof(config))).Environment)) { }

    internal UaePassClient(UaePassConfig config, ProviderTransport transport)
    {
        if (ProviderText.IsBlank(config.ClientId) || config.ClientId.Contains(':') ||
            ProviderText.IsBlank(config.ClientSecret))
            throw new ArgumentException("Provide valid UAE PASS client credentials.", nameof(config));
        if (!ProviderTransport.ValidCallback(config.RedirectUri, config.Environment))
            throw new ArgumentException("Provide the registered HTTPS redirect URI or a staging HTTP localhost URI.", nameof(config));
        _transport = transport;
        _redirectUri = config.RedirectUri;
        _credentials = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.UTF8.GetBytes(config.ClientId + ":" + config.ClientSecret)));
    }

    public async Task<UaePassToken> ExchangeAuthorizationCodeAsync(string code, CancellationToken cancellationToken = default)
    {
        if (ProviderText.IsBlank(code)) throw new ArgumentException("Provide an authorization code.", nameof(code));
        var path = "/idshub/token?grant_type=authorization_code&redirect_uri=" +
            WebUtility.UrlEncode(_redirectUri) + "&code=" + WebUtility.UrlEncode(code);
        // The provider expects the parameters in the query and the multipart header on an empty POST.
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(_transport.Origin, path));
        request.Headers.Authorization = _credentials;
        request.Content = new ByteArrayContent([]);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("multipart/form-data") { CharSet = "UTF-8" };
        return await RequestAsync("token", request, ParseToken, cancellationToken).ConfigureAwait(false);
    }

    public async Task<UaePassUserInfo> GetUserInfoAsync(string accessToken, CancellationToken cancellationToken = default)
    {
        if (!ProviderTransport.ValidBearer(accessToken))
            throw new ArgumentException("Provide a valid UAE PASS access token.", nameof(accessToken));
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(_transport.Origin, "/idshub/userinfo"));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        return await RequestAsync("userinfo", request, UaePassUserInfo.Parse, cancellationToken).ConfigureAwait(false);
    }

    public async Task<UaePassUserInfo> GetUserInfoFromCodeAsync(string code, CancellationToken cancellationToken = default)
    {
        var token = await ExchangeAuthorizationCodeAsync(code, cancellationToken).ConfigureAwait(false);
        return await GetUserInfoAsync(token.AccessToken, cancellationToken).ConfigureAwait(false);
    }

    private static UaePassToken ParseToken(JsonElement data)
    {
        if (!ProviderTransport.TryBearerToken(data, out var token, out var expires))
            throw new InvalidDataException();
        IReadOnlyList<string>? scopes = null;
        if (data.TryGetProperty("scope", out var scope))
        {
            if (scope.ValueKind != JsonValueKind.String) throw new InvalidDataException();
            scopes = Array.AsReadOnly(ProviderText.SplitScopes(scope.GetString()!));
        }
        return new UaePassToken(token, expires, scopes);
    }

    private Task<T> RequestAsync<T>(string operation, HttpRequestMessage request, Func<JsonElement, T> parse,
        CancellationToken cancellationToken) =>
        _transport.SendAsync(request, Timeout, (code, status) => new UaePassException(code, operation, status),
            async (response, ct) =>
            {
                int status = (int)response.StatusCode;
                if (status is >= 300 and < 400 or 429 or >= 500)
                    throw new UaePassException(status >= 400 ? "unavailable" : "invalid_response", operation, status);

                JsonElement data = default;
                try
                {
                    data = await ProviderTransport.ReadJsonAsync(response, ct).ConfigureAwait(false);
                }
                catch (Exception ex) when (!response.IsSuccessStatusCode &&
                    ex is JsonException or IOException or InvalidDataException or HttpRequestException or DecoderFallbackException)
                {
                    // A non-JSON provider rejection still has a meaningful HTTP status.
                    ct.ThrowIfCancellationRequested();
                }

                if (!response.IsSuccessStatusCode)
                    throw new UaePassException(RejectionCode(operation, status, data), operation, status);
                return parse(data);
            }, cancellationToken);

    private static string RejectionCode(string operation, int status, JsonElement data)
    {
        if (operation != "token") return "rejected";
        static string? GetString(JsonElement element, string key) =>
            element.ValueKind == JsonValueKind.Object && element.TryGetProperty(key, out var value) &&
            value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        var error = GetString(data, "error")?.ToLowerInvariant();
        var description = GetString(data, "error_description");
        if (status == 401 || error is "invalid_client" or "invalid_basic_header_authentication" ||
            description == "invalidHttpBasicAuthenticationToken")
            return "invalid_client";
        if (error == "invalid_grant")
            return description == "redirectUriMismatch" ? "redirect_mismatch" : "invalid_grant";
        return "rejected";
    }
}
