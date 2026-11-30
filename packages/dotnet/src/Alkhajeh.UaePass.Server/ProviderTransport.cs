using System.Buffers;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Alkhajeh.UaePass.Server;

public enum UaePassEnvironment { Staging, Production }

public abstract class UaePassBaseException(string code, string operation, string message, int? status = null)
    : Exception(message)
{
    public string Code { get; } = code;
    public string Operation { get; } = operation;
    public int? Status { get; } = status;
}

internal sealed partial class ProviderTransport(Uri origin, HttpClient client)
{
    private const int MaxJsonBytes = 256 * 1024;
    private static readonly System.Text.UTF8Encoding StrictUtf8 = new(false, true);
    private static readonly HttpClient SharedClient = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        AutomaticDecompression = DecompressionMethods.All,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5)
    })
    { Timeout = Timeout.InfiniteTimeSpan };
    private static readonly ProviderTransport Staging = new(new("https://stg-id.uaepass.ae"), SharedClient);
    private static readonly ProviderTransport Production = new(new("https://id.uaepass.ae"), SharedClient);

    internal Uri Origin { get; } = origin;

    internal static ProviderTransport For(UaePassEnvironment environment) => environment switch
    {
        UaePassEnvironment.Staging => Staging,
        UaePassEnvironment.Production => Production,
        _ => throw new ArgumentOutOfRangeException(nameof(environment))
    };

    internal async Task<T> SendAsync<T>(HttpRequestMessage request, TimeSpan timeout,
        Func<string, int?, UaePassBaseException> error,
        Func<HttpResponseMessage, CancellationToken, Task<T>> read, CancellationToken cancellationToken)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);
        int? status = null;
        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token)
                .ConfigureAwait(false);
            status = (int)response.StatusCode;
            return await read(response, deadline.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw new OperationCanceledException(cancellationToken);
        }
        catch (UaePassBaseException) { throw; }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            throw error(deadline.IsCancellationRequested ? "timeout" : status.HasValue ? "invalid_response" : "unavailable", status);
        }
    }

    internal static async Task<byte[]> ReadBytesAsync(HttpResponseMessage response, int limit, CancellationToken ct)
    {
        if (response.Content.Headers.ContentLength > limit)
            throw new InvalidDataException("Response exceeds the size limit.");

        using var stream = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        using var output = new MemoryStream();
        byte[] buffer = ArrayPool<byte>.Shared.Rent(16384);
        try
        {
            int count;
            while ((count = await stream.ReadAsync(buffer.AsMemory(), ct).ConfigureAwait(false)) != 0)
            {
                if (output.Length + count > limit)
                    throw new InvalidDataException("Response exceeds the size limit.");
                output.Write(buffer, 0, count);
            }
            return output.ToArray();
        }
        finally { ArrayPool<byte>.Shared.Return(buffer, clearArray: true); }
    }

    internal static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response, CancellationToken ct)
    {
        byte[] bytes = await ReadBytesAsync(response, MaxJsonBytes, ct).ConfigureAwait(false);
        // Validate the entire response, including UTF-8 in unknown profile claims.
        var text = StrictUtf8.GetString(bytes).AsMemory();
        if (text.Span.StartsWith("\uFEFF", StringComparison.Ordinal)) text = text[1..];
        using var document = JsonDocument.Parse(text, new JsonDocumentOptions { MaxDepth = MaxJsonBytes });
        return document.RootElement.Clone();
    }

    [GeneratedRegex(@"\A[A-Za-z0-9._~+/\-]+=*\z", RegexOptions.CultureInvariant)]
    private static partial Regex BearerPattern();

    internal static bool ValidBearer(string? value) => value is not null && BearerPattern().IsMatch(value);

    internal static bool TryBearerToken(JsonElement json, out string token, out long expires)
    {
        token = "";
        expires = 0;
        if (json.ValueKind != JsonValueKind.Object ||
            !json.TryGetProperty("token_type", out var type) || type.ValueKind != JsonValueKind.String ||
            !string.Equals(type.GetString(), "Bearer", StringComparison.OrdinalIgnoreCase) ||
            !json.TryGetProperty("access_token", out var access) || access.ValueKind != JsonValueKind.String ||
            !ValidBearer(access.GetString()) || !json.TryGetProperty("expires_in", out var lifetime) ||
            lifetime.ValueKind != JsonValueKind.Number || !lifetime.TryGetDouble(out double seconds) ||
            !(seconds > 0 && seconds <= 9_007_199_254_740_991 && Math.Truncate(seconds) == seconds))
            return false;
        token = access.GetString()!;
        expires = (long)seconds;
        return true;
    }

    internal static bool ValidCallback(string? value, UaePassEnvironment env)
    {
        if (value is null || !(value.StartsWith("https://", StringComparison.Ordinal) ||
            value.StartsWith("http://", StringComparison.Ordinal)) ||
            value.Any(c => ProviderText.IsWhiteSpace(c) || c < ' ' || c is '\u007f' or '#' or '\\') ||
            !Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.UserInfo.Length != 0 ||
            uri.Host.Length == 0) return false;
        return uri.Scheme == "https" || (env == UaePassEnvironment.Staging && uri.Host == "localhost");
    }

    internal static string ClassifyStatus(int status, string unauthorized) => status switch
    {
        429 or >= 500 => "unavailable",
        401 => unauthorized,
        >= 400 => "rejected",
        _ => "invalid_response"
    };
}
