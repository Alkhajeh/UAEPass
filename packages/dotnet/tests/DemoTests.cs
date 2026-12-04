using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Logging;
using Alkhajeh.UaePass.Server;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using UaePass.Demo;

namespace Alkhajeh.UaePass.Server.Tests;

public sealed class DemoTests
{
    private const string Idn = "784-1900-0000000-0";
    private const string Approval = "https://stg-id.uaepass.ae/trustedx-resources/esignsp/v2/ui?signerProcessId=process";
    private static readonly string Transaction = "/signing/app/transactions/" + new string('a', 32);
    private static readonly string Credential = "Bearer " + new string('x', 32);
    private static readonly byte[] Verified = "%PDF-1.7 verified"u8.ToArray();

    private sealed class Provider : IDemoProvider, ISigningTransaction
    {
        public string ClientId => "fixture";
        public int Exchanges, Starts, Finalizations, Deletions;
        public Signer Profile { get; set; } = new("fixture-uuid", Idn, "SOP3");
        public UaePassSigningStatus Status { get; set; } = UaePassSigningStatus.Finished;
        public string? LastLocale, LastLevel;
        public bool RejectSigner, FailFirstDelete, UncertainStart;
        public TaskCompletionSource? ExchangeStarted, FinishExchange, Finalizing, FinishValidation;
        public async Task<Signer> ExchangeAsync(string code, bool browser)
        {
            Exchanges++;
            ExchangeStarted?.TrySetResult();
            if (FinishExchange is not null) await FinishExchange.Task;
            if (code.StartsWith("invalid-", StringComparison.Ordinal)) throw new InvalidOperationException();
            return Profile;
        }

        public ISigningTransaction NewTransaction() => this;
        public Task<UaePassSigningProcess> CreateAsync(byte[] sample, string locale, string level)
        {
            Starts++;
            (LastLocale, LastLevel) = (locale, level);
            if (UncertainStart) throw new UaePassSigningException("timeout", "create");
            return Task.FromResult(new UaePassSigningProcess("process", "doc", Approval));
        }
        public Task<UaePassSigningStatus> GetStatusAsync(string processId) => Task.FromResult(Status);

        public async Task<byte[]> GetVerifiedPdfAsync(string documentId, Signer signer)
        {
            Finalizations++;
            Finalizing?.TrySetResult();
            if (FinishValidation is not null) await FinishValidation.Task;
            if (RejectSigner || !signer.Matches("CN=Fixture,serialNumber=" + Idn))
                throw new UaePassSigningValidationException("signer_unverified", "match_signer");
            return Verified;
        }

        public Task DeleteAsync(string processId)
        {
            if (++Deletions == 1 && FailFirstDelete) throw new UaePassSigningException("unavailable", "delete", 503);
            return Task.CompletedTask;
        }
    }

    private sealed class Clock : TimeProvider
    {
        private DateTimeOffset now = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => now;
        public void AdvanceHour() => now = now.AddHours(1);
    }

    private sealed record Reply(int Status, string Body, IHeaderDictionary Headers)
    {
        public string? Location => Headers.Location.FirstOrDefault();
        public string Session => Headers.SetCookie.Single()!.Split(';')[0];
    }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly ServiceProvider services = new ServiceCollection().AddOptions().BuildServiceProvider();
        private readonly DemoServer server;
        public Provider Provider { get; } = new();
        public Clock Clock { get; } = new();
        public Fixture() => server = new(Provider, "%PDF-1.7 original"u8.ToArray(), Clock);

        public async Task<Reply> Send(string method, string uri, string? bearer = null, string? body = null,
            string host = "localhost:8787", string? origin = null, string? cookie = null, string? mediaType = null)
        {
            var ctx = new DefaultHttpContext { RequestServices = services };
            ctx.Connection.LocalPort = 8787;
            ctx.Request.Method = method;
            ctx.Request.Host = new HostString(host);
            int query = uri.IndexOf('?');
            ctx.Request.Path = query < 0 ? uri : uri[..query];
            if (query >= 0) ctx.Request.QueryString = new(uri[query..]);
            if (origin is not null) ctx.Request.Headers.Origin = origin;
            if (cookie is not null) ctx.Request.Headers.Cookie = cookie;
            if (bearer is not null) ctx.Request.Headers.Authorization = bearer;
            byte[] bytes = Encoding.UTF8.GetBytes(body ?? "");
            using var input = new MemoryStream(bytes);
            ctx.Request.Body = input;
            ctx.Request.ContentLength = bytes.Length;
            if (body is not null) ctx.Request.ContentType = mediaType ?? "application/json";
            using var output = new MemoryStream();
            ctx.Response.Body = output;
            await server.HandleAsync(ctx);
            return new(ctx.Response.StatusCode, Encoding.UTF8.GetString(output.ToArray()), ctx.Response.Headers);
        }
        public async ValueTask DisposeAsync()
        {
            await server.DisposeAsync();
            await services.DisposeAsync();
        }
    }

    [Fact]
    public async Task KestrelServesBothLanguagesAndRejectsMalformedExchange()
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(options => options.Listen(System.Net.IPAddress.Loopback, 0));
        await using var app = builder.Build();
        await using var demo = new DemoServer(new Provider(), "%PDF-fixture"u8.ToArray(), TimeProvider.System);
        app.Run(demo.HandleAsync);
        await app.StartAsync();
        using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
        client.DefaultRequestHeaders.Host = "localhost:8787";
        Assert.Contains("Sign in with UAE PASS", await client.GetStringAsync("/signing"));
        Assert.Contains("تسجيل الدخول بالهوية الرقمية", await client.GetStringAsync("/signing?locale=ar"));
        client.DefaultRequestHeaders.Host = null;
        using var body = new StringContent("{}", Encoding.UTF8, "application/json");
        using var response = await client.PostAsync("/auth/uaepass", body);
        Assert.Equal(System.Net.HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("""{"ok":false}""", await response.Content.ReadAsStringAsync());
        await app.StopAsync();
    }

    [Fact]
    public async Task ExchangeRestrictsHostContentAndReturnsOnlySuccess()
    {
        await using var demo = new Fixture();
        const string host = "127.0.0.1:8787";
        const string url = "/auth/uaepass";
        Assert.Equal(403, (await demo.Send("POST", url, body: "{}", host: "example.com")).Status);
        Assert.Equal(405, (await demo.Send("GET", url, host: host)).Status);
        Assert.Equal(415, (await demo.Send("POST", url, body: "{}", host: host, mediaType: "text/plain")).Status);
        Assert.Equal(400, (await demo.Send("POST", url, body: new string('a', 4097), host: host)).Status);
        var result = await demo.Send("POST", url, body: """{"code":"fixture"}""", host: host);
        Assert.Equal(200, result.Status);
        Assert.Equal("""{"ok":true}""", result.Body);
        Assert.False(result.Headers.ContainsKey("Set-Cookie"));
        Assert.Equal(1, demo.Provider.Exchanges);
    }

    [Theory]
    [InlineData("en")]
    [InlineData("ar")]
    public async Task BrowserCorrelatesSingleUseCallbackAndPublishesVerifiedDownload(string locale)
    {
        await using var demo = new Fixture();
        const string root = "/signing";
        var login = await demo.Send("POST", root + "/login?locale=" + locale, origin: DemoServer.Origin);
        Assert.Equal(303, login.Status);
        var query = QueryHelpers.ParseQuery(new Uri(login.Location!).Query);
        Assert.Equal(locale, (string?)query["ui_locales"]);
        Assert.Equal(403, (await demo.Send("GET", root + "/auth/callback?state=wrong&code=fixture", cookie: login.Session)).Status);
        string callback = root + "/auth/callback?state=" + query["state"] + "&code=fixture";
        var authenticated = await demo.Send("GET", callback, cookie: login.Session);
        Assert.NotEqual(login.Session, authenticated.Session);
        foreach (var reply in new[] { login, authenticated })
        {
            var cookieHeader = Microsoft.Net.Http.Headers.SetCookieHeaderValue.Parse(reply.Headers.SetCookie.Single()!);
            Assert.True(cookieHeader.Secure);
            Assert.True(cookieHeader.HttpOnly);
            Assert.Equal(Microsoft.Net.Http.Headers.SameSiteMode.Lax, cookieHeader.SameSite);
            Assert.Equal("/signing", cookieHeader.Path.Value);
        }
        Assert.Equal(403, (await demo.Send("GET", callback, cookie: login.Session)).Status);
        Assert.Equal(1, demo.Provider.Exchanges);
        string cookie = authenticated.Session;
        Assert.Contains("dir=\"" + (locale == "ar" ? "rtl" : "ltr") + "\"", (await demo.Send("GET", root, cookie: cookie)).Body);
        Assert.Equal(200, (await demo.Send("GET", root + "/review.pdf", cookie: cookie)).Status);
        Assert.Equal(403, (await demo.Send("POST", root + "/start", cookie: cookie, origin: "https://example.org")).Status);
        Assert.Equal(Approval, (await demo.Send("POST", root + "/start", cookie: cookie, origin: DemoServer.Origin)).Location);
        Assert.Equal(locale, demo.Provider.LastLocale);
        Assert.Equal(403, (await demo.Send("GET", root + "/finish?signer_process_id=wrong", cookie: cookie)).Status);
        Assert.Equal(404, (await demo.Send("GET", root + "/download.pdf", cookie: cookie)).Status);
        demo.Provider.FailFirstDelete = true;
        Assert.Equal(root, (await demo.Send("GET", root + "/finish?signer_process_id=process", cookie: cookie)).Location);
        Assert.Equal(Encoding.UTF8.GetString(Verified), (await demo.Send("GET", root + "/download.pdf", cookie: cookie)).Body);
        await demo.Send("POST", root + "/check", cookie: cookie, origin: DemoServer.Origin);
        Assert.Equal(2, demo.Provider.Deletions);
        Assert.Equal(1, demo.Provider.Finalizations);
        demo.Clock.AdvanceHour();
        Assert.Equal(404, (await demo.Send("GET", root + "/download.pdf", cookie: cookie)).Status);
    }

    [Fact]
    public async Task SupersededSignInCannotReplaceNewSession()
    {
        await using var demo = new Fixture();
        var login = await demo.Send("POST", "/signing/login", origin: DemoServer.Origin);
        string? state = QueryHelpers.ParseQuery(new Uri(login.Location!).Query)["state"];
        demo.Provider.ExchangeStarted = new(TaskCreationOptions.RunContinuationsAsynchronously);
        demo.Provider.FinishExchange = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var inflight = demo.Send("GET", $"/signing/auth/callback?state={state}&code=fixture", cookie: login.Session);
        await demo.Provider.ExchangeStarted.Task;
        var replacement = await demo.Send("POST", "/signing/login", cookie: login.Session, origin: DemoServer.Origin);
        demo.Provider.FinishExchange.SetResult();
        Assert.NotEqual(login.Session, replacement.Session);
        Assert.False((await inflight).Headers.ContainsKey("Set-Cookie"));
    }

    [Fact]
    public async Task RejectedAuthorizationsDoNotExhaustSigningCapacity()
    {
        await using var demo = new Fixture();
        demo.Provider.Profile = new("fixture", Idn, "SOP2");
        for (int i = 0; i < 100; i++)
        {
            string path = "/signing/app/transactions/" + i.ToString("x32");
            bool invalid = i % 2 == 0;
            string code = (invalid ? "invalid-" : "ineligible-") + i;
            var rejected = await demo.Send("PUT", path, Credential, $$"""{"code":"{{code}}"}""");
            Assert.Equal(invalid ? 400 : 403, rejected.Status);
        }
        Assert.Equal(0, demo.Provider.Starts);
        demo.Provider.Profile = new("fixture", Idn, "SOP3");
        Assert.Equal(200, (await demo.Send("PUT", Transaction, Credential, """{"code":"fresh"}""")).Status);
        Assert.Equal(1, demo.Provider.Starts);
    }

    [Fact]
    public async Task FailedAuthorizationSharesResultAndRequiresFreshCodeOnRetry()
    {
        await using var demo = new Fixture();
        demo.Provider.ExchangeStarted = new(TaskCreationOptions.RunContinuationsAsynchronously);
        demo.Provider.FinishExchange = new(TaskCreationOptions.RunContinuationsAsynchronously);
        const string body = """{"code":"invalid-first"}""";
        var creating = demo.Send("PUT", Transaction, Credential, body);
        await demo.Provider.ExchangeStarted.Task;
        var resuming = demo.Send("PUT", Transaction, Credential);
        demo.Provider.FinishExchange.SetResult();
        foreach (var result in await Task.WhenAll(creating, resuming))
        {
            Assert.Equal(400, result.Status);
            Assert.Equal("""{"error":"invalid_authorization"}""", result.Body);
        }
        var missing = await demo.Send("PUT", Transaction, Credential);
        Assert.Equal(404, missing.Status);
        Assert.Equal("""{"error":"authorization_required"}""", missing.Body);
        Assert.Equal(400, (await demo.Send("PUT", Transaction, Credential, body)).Status);
        Assert.Equal(1, demo.Provider.Exchanges);
        Assert.Equal(0, demo.Provider.Starts);
        Assert.Equal(200, (await demo.Send("PUT", Transaction, Credential, """{"code":"fresh"}""")).Status);
        Assert.Equal(2, demo.Provider.Exchanges);
        Assert.Equal(1, demo.Provider.Starts);
    }

    [Fact]
    public async Task FlutterCoalescesCreationAndBindsLanguageLevelSurfaceAndCredential()
    {
        await using var demo = new Fixture();
        const string settings = "?level=advanced&locale=ar&return=web";
        demo.Provider.Profile = new("fixture", Idn, "SOP2");
        demo.Provider.ExchangeStarted = new(TaskCreationOptions.RunContinuationsAsynchronously);
        demo.Provider.FinishExchange = new(TaskCreationOptions.RunContinuationsAsynchronously);
        Assert.Equal(404, (await demo.Send("PUT", Transaction, Credential)).Status);
        var creating = demo.Send("PUT", Transaction + settings, Credential, """{"code":"fixture"}""");
        await demo.Provider.ExchangeStarted.Task;
        var resuming = demo.Send("PUT", Transaction + settings, Credential);
        Assert.Equal(404, (await demo.Send("PUT", Transaction, "Bearer " + new string('y', 32))).Status);
        demo.Provider.FinishExchange.SetResult();
        var created = await creating;
        Assert.Equal(200, created.Status);
        Assert.Equal(created.Body, (await resuming).Body);
        Assert.Equal(1, demo.Provider.Exchanges);
        Assert.Equal(1, demo.Provider.Starts);
        Assert.Equal("ar", demo.Provider.LastLocale);
        Assert.Equal("advanced", demo.Provider.LastLevel);
        Assert.Equal(409, (await demo.Send("PUT", Transaction + "?return=web&level=qualified", Credential)).Status);
        Assert.Equal(409, (await demo.Send("PUT", Transaction + "?return=web&locale=en", Credential)).Status);
        Assert.Equal(409, (await demo.Send("PUT", Transaction, Credential)).Status);
        Assert.EndsWith("/?signing=return&transaction=" + new string('a', 32),
            (await demo.Send("GET", "/signing/finish?signer_process_id=process")).Location);
        Assert.Equal(401, (await demo.Send("GET", Transaction + "/pdf")).Status);
        Assert.Equal(404, (await demo.Send("GET", Transaction + "/pdf", Credential)).Status);
        Assert.Equal("""{"status":"signed","signatureLevel":"advanced"}""",
            (await demo.Send("POST", Transaction + "/check", Credential)).Body);
        Assert.Equal(Encoding.UTF8.GetString(Verified), (await demo.Send("GET", Transaction + "/pdf", Credential)).Body);
        demo.Clock.AdvanceHour();
        Assert.Equal(404, (await demo.Send("GET", Transaction + "/pdf", Credential)).Status);
    }

    [Fact]
    public async Task PendingFinalizationBlocksDownloadsAndCoalescesChecks()
    {
        await using var demo = new Fixture();
        demo.Provider.Finalizing = new(TaskCreationOptions.RunContinuationsAsynchronously);
        demo.Provider.FinishValidation = new(TaskCreationOptions.RunContinuationsAsynchronously);
        demo.Provider.FailFirstDelete = true;
        await demo.Send("PUT", Transaction, Credential, """{"code":"fixture"}""");
        var completing = demo.Send("POST", Transaction + "/check", Credential);
        await demo.Provider.Finalizing.Task;
        try
        {
            Assert.Equal(404, (await demo.Send("GET", Transaction + "/pdf", Credential).WaitAsync(TimeSpan.FromSeconds(2))).Status);
            var duplicate = await demo.Send("POST", Transaction + "/check", Credential).WaitAsync(TimeSpan.FromSeconds(2));
            Assert.Equal("""{"status":"processing","signatureLevel":"qualified"}""", duplicate.Body);
        }
        finally { demo.Provider.FinishValidation.SetResult(); }
        Assert.Equal(200, (await completing).Status);
        Assert.Equal(1, demo.Provider.Finalizations);
        Assert.Equal(1, demo.Provider.Deletions);
        demo.Clock.AdvanceHour();
        Assert.Equal(404, (await demo.Send("GET", Transaction + "/pdf", Credential)).Status);
        Assert.Equal(2, demo.Provider.Deletions);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CanceledOrUnmatchedTransactionNeverReleasesPdf(bool canceled)
    {
        await using var demo = new Fixture();
        demo.Provider.Status = canceled ? UaePassSigningStatus.Canceled : UaePassSigningStatus.Finished;
        demo.Provider.RejectSigner = !canceled;
        await demo.Send("PUT", Transaction, Credential, """{"code":"fixture"}""");
        var check = await demo.Send("POST", Transaction + "/check", Credential);
        Assert.Contains(canceled ? "canceled" : "failed", check.Body);
        Assert.Equal(404, (await demo.Send("GET", Transaction + "/pdf", Credential)).Status);
        Assert.Equal(0, demo.Provider.Deletions);
    }

    [Fact]
    public async Task CreationTimeoutNeverStartsASecondProcessOnRetry()
    {
        await using var demo = new Fixture();
        demo.Provider.UncertainStart = true;
        var creation = await demo.Send("PUT", Transaction, Credential, """{"code":"fixture"}""");
        Assert.Equal(502, creation.Status);
        Assert.Equal("""{"error":"start-uncertain"}""", creation.Body);
        await demo.Send("PUT", Transaction, Credential);
        Assert.Equal(1, demo.Provider.Starts);
    }

    [Theory]
    [InlineData("serialNumber=784190000000000", true)]
    [InlineData(@"CN=Example\, Signer+OID.2.5.4.5=784-1900-0000000-0", true)]
    [InlineData("2.5.4.5=#130F373834313930303030303030303030", true)]
    [InlineData("CN=784190000000000", false)]
    [InlineData("serialNumber=784190000000000,2.5.4.5=784190000000000", false)]
    [InlineData(@"CN=Test\,serialNumber=784190000000000", false)]
    [InlineData("serialNumber=784190000000001", false)]
    public void StagingSignerMatcherRequiresOneCertificateSerialNumber(string subject, bool expected) =>
        Assert.Equal(expected, new Signer("uuid", Idn, "SOP3").Matches(subject));
}
