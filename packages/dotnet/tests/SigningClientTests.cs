using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Alkhajeh.UaePass.Server;

namespace Alkhajeh.UaePass.Server.Tests;

internal sealed class SigningHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> send) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) => send(request, ct);
}

public sealed class SigningClientTests
{
    private const string Api = "/trustedx-resources/esignsp/v2";
    private const string Host = "https://stg-id.uaepass.ae";
    private static readonly UaePassSigningConfig Config = new(UaePassEnvironment.Staging, "client", "secret", "http://localhost:8787/finish");
    private static readonly UaePassCreateSigningProcessInput Input = new("%PDF-1.7\n"u8.ToArray(), "input.pdf", new("Sign1"));
    private static readonly Uri Origin = new(Host);
    private static readonly string Approval = Host + Api + "/ui?signerProcessId=p1";

    private static HttpResponseMessage Json(object obj, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status) { Content = new StringContent(JsonSerializer.Serialize(obj), Encoding.UTF8, "application/json") };

    private static HttpResponseMessage Token(string value = "token1") =>
        Json(new { access_token = value, token_type = "Bearer", expires_in = 60 });

    private static object Process(string approval, params object[] documents) => new
    {
        id = "p1",
        tasks = new { pending = new[] { new { type = "UserBrowserTask", url = approval } } },
        documents
    };

    private static bool IsToken(HttpRequestMessage req) => req.RequestUri!.AbsolutePath == "/trustedx-authserver/oauth/main-as/token";

    [Theory]
    [InlineData(UaePassSignatureLevel.Qualified, "en", null, "en_US", "qualified")]
    [InlineData(UaePassSignatureLevel.Advanced, "ar", UaePassSignatureAppearance.SignerAndDateTime, "ar_AE", "advanced")]
    [InlineData(UaePassSignatureLevel.Advanced, "en", UaePassSignatureAppearance.Hidden, "en_US", "advanced")]
    [InlineData(UaePassSignatureLevel.Qualified, "ar", UaePassSignatureAppearance.DateTimeOnly, "ar_AE", "qualified")]
    public async Task UploadBuildsExpectedProcess(UaePassSignatureLevel level, string locale, UaePassSignatureAppearance? appearance,
        string expectedLocale, string expectedLevel)
    {
        var observed = new List<(string Method, string Path, string? Authorization)>();
        string? tokenType = null;
        string? tokenQuery = null;
        byte[]? document = null;
        JsonElement process = default;
        using var http = new HttpClient(new SigningHandler(async (req, ct) =>
        {
            observed.Add((req.Method.Method, req.RequestUri!.AbsolutePath, req.Headers.Authorization?.ToString()));
            if (IsToken(req))
            {
                tokenType = req.Content?.Headers.ContentType?.ToString();
                tokenQuery = req.RequestUri.Query;
                return Token();
            }
            var parts = ((MultipartFormDataContent)req.Content!).ToArray();
            using var data = JsonDocument.Parse(await parts[0].ReadAsByteArrayAsync(ct));
            process = data.RootElement.Clone();
            document = await parts[1].ReadAsByteArrayAsync(ct);
            return Json(Process(Approval, new { id = "d1", url = Host + Api + "/documents/d1", content = Host + Api + "/documents/d1/content" }),
                HttpStatusCode.Created);
        }));
        var client = new UaePassSigningClient(Config, new(Origin, http));
        var field = new UaePassSignatureField("Sign1", new(null, new(10, 20, 30, 40)), appearance);
        var result = await client.CreateProcessAsync(Input with { SignatureField = field, SignatureLevel = level, Locale = locale });
        Assert.Equal(new UaePassSigningProcess("p1", "d1", Approval), result);
        Assert.Equal(Input.Pdf, document);
        Assert.Equal("text/plain", tokenType);
        Assert.Equal("?grant_type=client_credentials&scope=urn%3Asafelayer%3Aeidas%3Asign%3Aprocess%3Adocument", tokenQuery);
        Assert.Equal(("POST", "/trustedx-authserver/oauth/main-as/token", "Basic Y2xpZW50OnNlY3JldA=="), observed[0]);
        Assert.Equal(("POST", Api + "/signer_processes", "Bearer token1"), observed[1]);
        Assert.Equal(expectedLocale, process.GetProperty("ui_locales")[0].GetString());
        Assert.Equal(expectedLevel, process.GetProperty("labels")[0][2].GetString());
        Assert.Equal(Config.FinishCallbackUrl, process.GetProperty("finish_callback_url").GetString());
        var wireField = process.GetProperty("signer").GetProperty("parameters").GetProperty("signature_field");
        Assert.Equal("last", wireField.GetProperty("location").GetProperty("page").GetProperty("number").GetString());
        Assert.Equal(40, wireField.GetProperty("location").GetProperty("rectangle").GetProperty("height").GetDouble());
        Assert.Equal(appearance.HasValue, wireField.TryGetProperty("appearance", out var wireAppearance));
        if (appearance == UaePassSignatureAppearance.Hidden) Assert.Empty(wireAppearance.EnumerateObject());
        if (appearance is UaePassSignatureAppearance.DateTimeOnly or UaePassSignatureAppearance.SignerAndDateTime)
            Assert.Equal(appearance == UaePassSignatureAppearance.DateTimeOnly ? 1 : 2,
                wireAppearance.GetProperty("signature_details").GetProperty("details").GetArrayLength());
    }

    [Fact]
    public async Task QueuedUploadRetainsOriginalDocument()
    {
        byte[] original = "%PDF-first"u8.ToArray();
        using var form = SigningProcess.Form(Input with { Pdf = original }, Config);
        original[^1] = (byte)'X';
        Assert.Equal("%PDF-first"u8.ToArray(), await form.Last().ReadAsByteArrayAsync());
    }

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UnixEpoch;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public async Task ConcurrentCallsShareTokenAndRenewFifteenSecondsBeforeExpiry()
    {
        var clock = new Clock();
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int issued = 0;
        using var http = new HttpClient(new SigningHandler(async (req, ct) =>
        {
            if (!IsToken(req)) return Json(new { status = "finished" });
            var count = Interlocked.Increment(ref issued);
            await release.Task.WaitAsync(ct);
            return Token($"issued-{count}");
        }));
        var client = new UaePassSigningClient(Config, new(Origin, http), clock);
        var first = client.GetProcessResultAsync("p1");
        using var cts = new CancellationTokenSource();
        var canceled = client.GetProcessResultAsync("p1", cts.Token);
        var third = client.GetProcessResultAsync("p2");
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => canceled);
        release.SetResult();
        await Task.WhenAll(first, third);
        Assert.Equal(1, issued);
        clock.Now = clock.Now.AddMilliseconds(44999);
        await client.GetProcessResultAsync("p1");
        Assert.Equal(1, issued);
        clock.Now = clock.Now.AddMilliseconds(1);
        await client.GetProcessResultAsync("p1");
        Assert.Equal(2, issued);
        await new UaePassSigningClient(Config, new(Origin, http)).GetProcessResultAsync("p1");
        Assert.Equal(3, issued);
    }

    [Theory]
    [InlineData("create", 1)]
    [InlineData("result", 2)]
    [InlineData("download", 2)]
    [InlineData("delete", 2)]
    public async Task TokenRejectionHasBoundedRetries(string operation, int expectedCount)
    {
        int grants = 0, attempts = 0;
        using var http = new HttpClient(new SigningHandler((req, _) =>
        {
            if (IsToken(req)) return Task.FromResult(Token($"token-{++grants}"));
            attempts++;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Unauthorized) { Content = new StringContent("sensitive") });
        }));
        var client = new UaePassSigningClient(Config, new(Origin, http));
        var error = await Assert.ThrowsAsync<UaePassSigningException>(async () =>
        {
            switch (operation)
            {
                case "create": await client.CreateProcessAsync(Input); break;
                case "result": await client.GetProcessResultAsync("p1"); break;
                case "download": await client.DownloadSignedPdfAsync("d1"); break;
                case "delete": await client.DeleteProcessAsync("p1"); break;
            }
        });
        Assert.Equal(expectedCount, grants);
        Assert.Equal(expectedCount, attempts);
        Assert.Equal(("invalid_token", operation, (int?)401), (error.Code, error.Operation, error.Status));
        Assert.DoesNotContain("sensitive", error.ToString());
    }

    [Fact]
    public async Task LateTokenRejectionPreservesReplacement()
    {
        int grants = 0, requests = 0;
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var http = new HttpClient(new SigningHandler(async (req, ct) =>
        {
            if (IsToken(req)) return Token($"token-{++grants}");
            if (++requests == 1) await release.Task.WaitAsync(ct);
            return req.Headers.Authorization?.Parameter == "token-1" ? new(HttpStatusCode.Unauthorized) : Json(new { status = "finished" });
        }));
        var client = new UaePassSigningClient(Config, new(Origin, http));
        var late = client.GetProcessResultAsync("p1");
        await client.GetProcessResultAsync("p2");
        release.SetResult();
        await late;
        Assert.Equal(2, grants);
        Assert.Equal(4, requests);
    }

    [Theory]
    [InlineData("finished", UaePassSigningStatus.Finished)]
    [InlineData("canceled", UaePassSigningStatus.Canceled)]
    [InlineData("failed_documents", UaePassSigningStatus.FailedDocuments)]
    [InlineData("failed", UaePassSigningStatus.Failed)]
    [InlineData("pending", null)]
    public async Task ReadsOnlyTerminalStatuses(string value, UaePassSigningStatus? status)
    {
        using var http = new HttpClient(new SigningHandler((req, _) => Task.FromResult(IsToken(req) ? Token() : Json(new { status = value }))));
        var client = new UaePassSigningClient(Config, new(Origin, http));
        if (status is null)
        {
            var error = await Assert.ThrowsAsync<UaePassSigningException>(() => client.GetProcessResultAsync("a-b_C"));
            Assert.Equal("invalid_response", error.Code);
        }
        else Assert.Equal(status, (await client.GetProcessResultAsync("a-b_C")).Status);
    }

    [Fact]
    public async Task RejectsInconsistentProviderReferences()
    {
        string doc = Host + Api + "/documents/d1";
        object[] payloads =
        [
            Process(Approval.Replace(Host, "https://other.example"), new { id = "d1" }),
            Process(Approval + "&signerProcessId=p1", new { id = "d1" }),
            Process(Approval + "#fragment", new { id = "d1" }),
            Process(Approval + "&extra=\ufeff", new { id = "d1" }),
            Process(Approval.Replace("?signerProcessId", "??signerProcessId"), new { id = "d1" }),
            Process(Approval.Replace("=p1", "=p2"), new { id = "d1" }),
            Process(Approval), Process(Approval, new { id = "d1" }, new { id = "d2" }),
            Process(Approval, new { id = "d2", url = doc }), Process(Approval, new { content = doc }),
            Process(Approval, new { url = doc + "?other=true" }), Process(Approval, new { content = doc + "/content/" }),
            Process(Approval, new { id = 1, url = doc })
        ];
        foreach (var payload in payloads)
        {
            using var http = new HttpClient(new SigningHandler((req, _) => Task.FromResult(IsToken(req) ? Token() : Json(payload, HttpStatusCode.Created))));
            var client = new UaePassSigningClient(Config, new(Origin, http));
            var error = await Assert.ThrowsAsync<UaePassSigningException>(() => client.CreateProcessAsync(Input));
            Assert.Equal(("invalid_response", "create", (int?)201), (error.Code, error.Operation, error.Status));
        }
    }

    [Fact]
    public async Task ValidatesInputsBeforeTokenRequest()
    {
        int requests = 0;
        using var http = new HttpClient(new SigningHandler((_, _) => { requests++; throw new InvalidOperationException(); }));
        var transport = new ProviderTransport(Origin, http);
        Assert.Throws<ArgumentException>(() => new UaePassSigningClient(Config with { FinishCallbackUrl = "http://localhost/end?%73tatus=x" }, transport));
        Assert.Throws<ArgumentException>(() => new UaePassSigningClient(Config with { ClientId = "bad:client" }, transport));
        Assert.Throws<ArgumentOutOfRangeException>("config", () => new UaePassSigningClient(Config with { MaxUploadPdfBytes = 20 * 1024 * 1024 + 1 }, transport));
        var client = new UaePassSigningClient(Config with { MaxUploadPdfBytes = 64 }, transport);
        var oversized = new byte[65];
        Input.Pdf.CopyTo(oversized, 0);
        foreach (var input in new[] { Input with { Filename = "dir/file" }, Input with { Pdf = [] }, Input with { Pdf = oversized },
            Input with { Locale = "fr" }, Input with { Filename = "\ufeff" }, Input with { SignatureField = new("\ufeff") }, Input with { SignatureLevel = (UaePassSignatureLevel)10 },
            Input with { SignatureField = new("Bad\nField") }, Input with { SignatureField = new("F", new(0, new(0, 0, 1, 1))) },
            Input with { SignatureField = new("F", new(1, new(0, 0, 0, 1))) }, Input with { SignatureField = new("F", Appearance: (UaePassSignatureAppearance)99) } })
            await Assert.ThrowsAsync<ArgumentException>(() => client.CreateProcessAsync(input));
        await Assert.ThrowsAsync<ArgumentException>(() => client.GetProcessResultAsync("../other"));
        Assert.Equal(0, requests);
    }

    [Theory]
    [InlineData("application/pdf", true, 0, true)]
    [InlineData("application/octet-stream", true, 0, false)]
    [InlineData("application/pdf", false, 0, false)]
    [InlineData("application/pdf", true, 33554433, false)]
    public async Task ValidatesDownloadedPdf(string media, bool pdf, int advertised, bool valid)
    {
        byte[] content = pdf ? Input.Pdf : "invalid"u8.ToArray();
        using var http = new HttpClient(new SigningHandler((req, _) =>
        {
            if (IsToken(req)) return Task.FromResult(Token());
            var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(content) };
            response.Content.Headers.ContentType = new MediaTypeHeaderValue(media);
            if (advertised != 0) response.Content.Headers.ContentLength = advertised;
            return Task.FromResult(response);
        }));
        var client = new UaePassSigningClient(Config, new(Origin, http));
        if (valid) Assert.Equal(content, await client.DownloadSignedPdfAsync("d1"));
        else Assert.Equal("invalid_response", (await Assert.ThrowsAsync<UaePassSigningException>(
            () => client.DownloadSignedPdfAsync("d1"))).Code);
    }
}
