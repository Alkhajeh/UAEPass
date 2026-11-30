using System.Net.Http.Headers;
using System.Text;

namespace Alkhajeh.UaePass.Server;

/// <summary>Creates and manages single-document signing processes. Reuse the client within a transaction.</summary>
public sealed class UaePassSigningClient
{
    private sealed record SigningToken(string Value, double ReuseUntil);
    private readonly UaePassSigningConfig config;
    private readonly ProviderTransport transport;
    private readonly TimeProvider clock;
    private readonly object tokenLock = new();
    private SigningToken? cachedToken;
    private Task<SigningToken>? pendingToken;

    public UaePassSigningClient(UaePassSigningConfig config)
        : this(config, ProviderTransport.For((config ?? throw new ArgumentNullException(nameof(config))).Environment)) { }

    internal UaePassSigningClient(UaePassSigningConfig config, ProviderTransport transport, TimeProvider? clock = null)
    {
        if (ProviderText.IsBlank(config.ClientId) || config.ClientId.Contains(':') ||
            ProviderText.IsBlank(config.ClientSecret))
            throw new ArgumentException("Provide valid UAE PASS signing client credentials.");
        if (!ProviderTransport.ValidCallback(config.FinishCallbackUrl, config.Environment) ||
            SigningProcess.Query(new Uri(config.FinishCallbackUrl)).Any(q => q.Key is "signer_process_id" or "status"))
            throw new ArgumentException("Provide a registered signing finish callback URL.");
        if (config.MaxUploadPdfBytes is <= 0 or > 20 * 1024 * 1024)
            throw new ArgumentOutOfRangeException(nameof(config), config.MaxUploadPdfBytes,
                "MaxUploadPdfBytes must be between 1 byte and 20 MiB.");
        this.config = config;
        this.transport = transport;
        this.clock = clock ?? TimeProvider.System;
    }

    private async Task<SigningToken> AcquireAsync()
    {
        var started = clock.GetUtcNow().ToUnixTimeMilliseconds();
        const string tokenPath = "/trustedx-authserver/oauth/main-as/token?grant_type=client_credentials&scope=urn%3Asafelayer%3Aeidas%3Asign%3Aprocess%3Adocument";
        using var request = Request(HttpMethod.Post, tokenPath);
        request.Headers.Authorization = new AuthenticationHeaderValue("Basic",
            Convert.ToBase64String(Encoding.UTF8.GetBytes($"{config.ClientId}:{config.ClientSecret}")));
        request.Content = new ByteArrayContent([]);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("text/plain");

        var token = await SendAsync("token", request, 200, async (response, ct) =>
        {
            var json = await ProviderTransport.ReadJsonAsync(response, ct).ConfigureAwait(false);
            if (!ProviderTransport.TryBearerToken(json, out var value, out var expires)) throw new FormatException();
            return new SigningToken(value, started + (expires - 15) * 1000d);
        }, CancellationToken.None).ConfigureAwait(false);
        lock (tokenLock) cachedToken = token;
        return token;
    }

    private Task<SigningToken> TokenAsync(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        lock (tokenLock)
        {
            if (cachedToken is { } token && clock.GetUtcNow().ToUnixTimeMilliseconds() < token.ReuseUntil)
                return Task.FromResult(token);
            if (pendingToken is null || pendingToken.IsCompleted) pendingToken = AcquireAsync();
            // Each caller can cancel its wait while another still needs the same bounded provider request.
            return pendingToken.WaitAsync(cancellationToken);
        }
    }

    private HttpRequestMessage Request(HttpMethod method, string path) => new(method, new Uri(transport.Origin, path));

    private Task<T> SendAsync<T>(string operation, HttpRequestMessage request, int expectedStatus,
        Func<HttpResponseMessage, CancellationToken, Task<T>> read, CancellationToken cancellationToken)
    {
        var timeout = TimeSpan.FromSeconds(operation is "download" or "create" ? 60 : 15);
        return transport.SendAsync(request, timeout,
            (code, status) => new UaePassSigningException(code, operation, status),
            (response, ct) =>
            {
                int status = (int)response.StatusCode;
                if (status != expectedStatus)
                    throw new UaePassSigningException(
                        ProviderTransport.ClassifyStatus(status, operation == "token" ? "invalid_client" : "invalid_token"),
                        operation, status);
                return read(response, ct);
            }, cancellationToken);
    }

    private async Task<T> AuthorizedAsync<T>(string operation, Func<HttpRequestMessage> createRequest, int status,
        Func<HttpResponseMessage, CancellationToken, Task<T>> read, CancellationToken cancellationToken)
    {
        for (int attempt = 0; ; attempt++)
        {
            var token = await TokenAsync(cancellationToken).ConfigureAwait(false);
            using var request = createRequest();
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token.Value);
            try
            {
                return await SendAsync(operation, request, status, read, cancellationToken).ConfigureAwait(false);
            }
            catch (UaePassSigningException e) when (e.Code == "invalid_token")
            {
                lock (tokenLock)
                    if (ReferenceEquals(token, cachedToken)) cachedToken = null;
                if (operation == "create" || attempt > 0) throw;
            }
        }
    }

    public async Task<UaePassSigningProcess> CreateProcessAsync(UaePassCreateSigningProcessInput input,
        CancellationToken cancellationToken = default)
    {
        using var form = SigningProcess.Form(input, config);
        return await AuthorizedAsync("create", () =>
        {
            var request = Request(HttpMethod.Post, SigningProcess.Processes);
            request.Content = form;
            request.Headers.CacheControl = new CacheControlHeaderValue { NoCache = true };
            return request;
        }, 201, async (response, ct) => SigningProcess.Parse(
            await ProviderTransport.ReadJsonAsync(response, ct).ConfigureAwait(false), transport.Origin),
            cancellationToken).ConfigureAwait(false);
    }

    public Task<UaePassSigningResult> GetProcessResultAsync(string processId, CancellationToken cancellationToken = default)
    {
        if (!SigningProcess.IsId(processId)) throw new ArgumentException("Provide a valid UAE PASS signing process ID.");
        return AuthorizedAsync("result", () => Request(HttpMethod.Get, $"{SigningProcess.Processes}/{processId}/result"),
            200, async (response, ct) =>
            {
                var json = await ProviderTransport.ReadJsonAsync(response, ct).ConfigureAwait(false);
                var status = json.GetProperty("status").GetString() switch
                {
                    "finished" => UaePassSigningStatus.Finished,
                    "canceled" => UaePassSigningStatus.Canceled,
                    "failed" => UaePassSigningStatus.Failed,
                    "failed_documents" => UaePassSigningStatus.FailedDocuments,
                    _ => throw new FormatException()
                };
                return new UaePassSigningResult(status);
            }, cancellationToken);
    }

    public Task<byte[]> DownloadSignedPdfAsync(string documentId, CancellationToken cancellationToken = default)
    {
        if (!SigningProcess.IsId(documentId)) throw new ArgumentException("Provide a valid UAE PASS document ID.");
        return AuthorizedAsync("download", () =>
        {
            var request = Request(HttpMethod.Get, $"{SigningProcess.Documents}/{documentId}/content");
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/pdf"));
            return request;
        }, 200, async (response, ct) =>
        {
            if (!string.Equals(response.Content.Headers.ContentType?.MediaType, "application/pdf", StringComparison.OrdinalIgnoreCase))
                throw new FormatException();
            var pdf = await ProviderTransport.ReadBytesAsync(response, 32 * 1024 * 1024, ct).ConfigureAwait(false);
            return SigningInput.IsPdf(pdf) ? pdf : throw new FormatException();
        }, cancellationToken);
    }

    public Task DeleteProcessAsync(string processId, CancellationToken cancellationToken = default)
    {
        if (!SigningProcess.IsId(processId)) throw new ArgumentException("Provide a valid UAE PASS signing process ID.");
        return AuthorizedAsync("delete", () => Request(HttpMethod.Delete, $"{SigningProcess.Processes}/{processId}"),
            204, (_, _) => Task.FromResult(true), cancellationToken);
    }
}
