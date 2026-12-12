using System.Net;
using System.Text;
using System.Text.Json;
using Alkhajeh.UaePass.Server;
using Xunit;

namespace Alkhajeh.UaePass.Server.Tests;

public sealed class AuthClientTests
{
    private const string Registered = "https://EXAMPLE.test:443/callback?app=demo%20app";
    private static readonly UaePassConfig Config = new(UaePassEnvironment.Staging, "fixture-client", "fixture-secret", Registered);
    private static readonly Uri Origin = new("https://stg-id.uaepass.ae/");
    private const string Token = """{"access_token":"opaque+/_~.-=","token_type":"beAREr","expires_in":3600,"scope":"profile   extra","id_token":"ignore"}""";

    private sealed class Handler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> send) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) => send(request, ct);
    }

    private static HttpResponseMessage Reply(string body, int status = 200) =>
        new((HttpStatusCode)status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    private static UaePassClient Client(HttpClient http) => new(Config, new ProviderTransport(Origin, http));

    [Theory]
    [InlineData("784000000000001", "subject-a", null)]
    [InlineData("784-0000-0000000-1", "subject-b", null)]
    [InlineData(null, "visitor", "missing_idn")]
    [InlineData("", "subject", "missing_idn")]
    [InlineData("784-000000000001", "subject", "invalid_idn")]
    [InlineData("784000000000002", "subject", "identity_mismatch")]
    public async Task VerifiesOnlyNormalizedFaceIdn(string? idn, string sub, string? failure)
    {
        var paths = new List<string>();
        using var http = new HttpClient(new Handler((request, _) =>
        {
            paths.Add(request.RequestUri!.AbsolutePath);
            if (request.Method == HttpMethod.Post)
            {
                Assert.Equal(Registered, System.Web.HttpUtility.ParseQueryString(request.RequestUri.Query)["redirect_uri"]);
                Assert.Equal("Basic Zml4dHVyZS1jbGllbnQ6Zml4dHVyZS1zZWNyZXQ=", request.Headers.Authorization?.ToString());
                return Task.FromResult(Reply(Token));
            }
            return Task.FromResult(Reply(JsonSerializer.Serialize(new { sub, idn })));
        }));
        var client = new UaePassFaceVerificationClient(Config, new ProviderTransport(Origin, http));
        var result = client.VerifyAsync("fixture-code", "784-0000-0000000-1");
        if (failure is null) await result;
        else
        {
            var error = await Assert.ThrowsAsync<UaePassException>(() => result);
            Assert.Equal((failure, "userinfo"), (error.Code, error.Operation));
            Assert.DoesNotContain("784", error.Message);
            Assert.DoesNotContain("fixture", error.Message);
        }
        Assert.Equal(new[] { "/idshub/token", "/idshub/userinfo" }, paths);
    }

    [Fact]
    public async Task FaceChecksInputBeforeExchangeAndPropagatesProviderFailureOnce()
    {
        Assert.Throws<ArgumentException>(() => new UaePassFaceVerificationClient(Config with { ClientId = "sandbox_stage" }));
        int requests = 0;
        using var http = new HttpClient(new Handler((_, _) =>
        {
            requests++;
            return Task.FromResult(Reply("""{"error":"invalid_grant"}""", 400));
        }));
        var client = new UaePassFaceVerificationClient(Config, new ProviderTransport(Origin, http));
        foreach (string invalid in new[] { "", "784-000000000001", "784000000000001\n", "123000000000001" })
            await Assert.ThrowsAsync<ArgumentException>(() => client.VerifyAsync("fixture-code", invalid));
        Assert.Equal(0, requests);
        var error = await Assert.ThrowsAsync<UaePassException>(() => client.VerifyAsync("fixture-code", "784000000000001"));
        Assert.Equal("invalid_grant", error.Code);
        Assert.Equal(1, requests);
    }

    [Fact]
    public async Task ExchangesOnceAndFetchesProfileWithOriginalRedirectAndOpaqueCode()
    {
        var calls = new List<string>();
        using var http = new HttpClient(new Handler(async (request, ct) =>
        {
            var uri = request.RequestUri!;
            calls.Add(uri.AbsolutePath);
            Assert.Equal(Origin.Authority, uri.Authority);
            if (request.Method == HttpMethod.Post)
            {
                var query = System.Web.HttpUtility.ParseQueryString(uri.Query);
                Assert.Equal(3, query.Count);
                Assert.Equal("authorization_code", query["grant_type"]);
                Assert.Equal("code+opaque/fixture", query["code"]);
                Assert.Equal(Registered, query["redirect_uri"]);
                Assert.Equal("Basic Zml4dHVyZS1jbGllbnQ6Zml4dHVyZS1zZWNyZXQ=", request.Headers.Authorization?.ToString());
                Assert.Equal("multipart/form-data; charset=UTF-8", request.Content!.Headers.ContentType?.ToString());
                Assert.Empty(await request.Content.ReadAsByteArrayAsync(ct));
                return Reply(Token);
            }
            Assert.Equal(HttpMethod.Get, request.Method);
            Assert.Empty(uri.Query);
            Assert.Equal("Bearer opaque+/_~.-=", request.Headers.Authorization?.ToString());
            return Reply("""{"uuid":"resident-id","sub":"provider/sub","userType":"SOP3"}""");
        }));

        var profile = await Client(http).GetUserInfoFromCodeAsync("code+opaque/fixture");
        Assert.Equal(new[] { "/idshub/token", "/idshub/userinfo" }, calls);
        Assert.Equal("resident-id", profile.Uuid);
        Assert.Equal("provider/sub", profile.Sub);
        Assert.Equal(UaePassUserType.SOP3, profile.UserType);
    }

    [Fact]
    public async Task ReturnsOnlyServerTokenExpiryAndGrantedScopes()
    {
        using var http = new HttpClient(new Handler((_, _) => Task.FromResult(Reply(Token))));
        var token = await Client(http).ExchangeAuthorizationCodeAsync("code");
        Assert.Equal("opaque+/_~.-=", token.AccessToken);
        Assert.Equal(3600, token.ExpiresInSeconds);
        Assert.Equal(new[] { "profile", "extra" }, token.Scopes);
        Assert.DoesNotContain(token.AccessToken, token.ToString());
        Assert.DoesNotContain(Config.ClientSecret, Config.ToString());
    }

    [Fact]
    public async Task PreservesCaseSensitiveOptionalAndExtensionClaims()
    {
        const string json = """
            {"uuid":"  ","sub":"opaque-id","unifiedID":"first","unifiedId":"second","firstnameAR":"اسم",
             "profileType":"3","userType":"SOP4","gender":"Unspecified","email":null,"idn":"fixture",
             "amr":["method"],"extension":{"approved":true},"nullExtension":null}
            """;
        using var http = new HttpClient(new Handler((_, _) => Task.FromResult(Reply(json))));
        var profile = await Client(http).GetUserInfoAsync("fixture");
        Assert.Null(profile.Uuid);
        Assert.False(profile.Claims.ContainsKey("uuid"));
        Assert.False(profile.Claims.ContainsKey("email"));
        Assert.Equal("opaque-id", profile.Sub);
        Assert.Equal("first", profile.UnifiedId);
        Assert.Equal("second", profile.AlternateUnifiedId);
        Assert.Equal("اسم", profile.FirstNameAr);
        Assert.Equal("3", profile.ProfileType);
        Assert.Equal("SOP4", profile.UserType);
        Assert.Equal("Unspecified", profile.Gender);
        Assert.Equal(new[] { "method" }, profile.Amr);
        Assert.True(profile.Claims["extension"].GetProperty("approved").GetBoolean());
        Assert.Equal(JsonValueKind.Null, profile.Claims["nullExtension"].ValueKind);
    }

    [Theory]
    [InlineData("""{"uuid":"id","sub":"","amr":null}""")]
    [InlineData("""{"uuid":null,"sub":"id","profileType":"2"}""")]
    [InlineData("""{"uuid":"\uFEFF","sub":"id"}""")]
    public async Task OmitsBlankIdentifiersAndNullAmr(string json)
    {
        using var http = new HttpClient(new Handler((_, _) => Task.FromResult(Reply(json))));
        var profile = await Client(http).GetUserInfoAsync("valid");
        Assert.True(profile.Uuid == "id" ^ profile.Sub == "id");
        Assert.False(profile.Claims.ContainsKey("amr"));
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("[]")]
    [InlineData("""{"uuid":"","sub":"  "}""")]
    [InlineData("""{"sub":false,"uuid":"id"}""")]
    [InlineData("""{"sub":"id","idType":42}""")]
    [InlineData("""{"sub":"id","amr":"method"}""")]
    [InlineData("""{"sub":"id","amr":["method",42]}""")]
    public async Task RejectsMalformedProfiles(string json)
    {
        using var http = new HttpClient(new Handler((_, _) => Task.FromResult(Reply(json))));
        var error = await Assert.ThrowsAsync<UaePassException>(() => Client(http).GetUserInfoAsync("valid"));
        Assert.Equal(("invalid_response", "userinfo", (int?)200), (error.Code, error.Operation, error.Status));
    }

    [Theory]
    [InlineData(400, """{"error":"invalid_grant"}""", "invalid_grant")]
    [InlineData(400, """{"error":"invalid_grant","error_description":"redirectUriMismatch"}""", "redirect_mismatch")]
    [InlineData(400, """{"error":"Invalid_basic_header_authentication"}""", "invalid_client")]
    [InlineData(400, """{"error_description":"invalidHttpBasicAuthenticationToken"}""", "invalid_client")]
    [InlineData(401, "fixture-secret", "invalid_client")]
    [InlineData(403, "forbidden", "rejected")]
    [InlineData(429, "", "unavailable")]
    [InlineData(503, "Not JSON", "unavailable")]
    [InlineData(302, "", "invalid_response")]
    [InlineData(200, "Not JSON", "invalid_response")]
    [InlineData(200, """{"access_token":"token","expires_in":"3600","token_type":"Bearer"}""", "invalid_response")]
    [InlineData(200, """{"access_token":"token","expires_in":0,"token_type":"Bearer"}""", "invalid_response")]
    [InlineData(200, """{"access_token":"token","expires_in":5,"scope":null,"token_type":"Bearer"}""", "invalid_response")]
    [InlineData(200, """{"access_token":"token","expires_in":5,"token_type":"MAC"}""", "invalid_response")]
    [InlineData(200, """{"access_token":"badĀtoken","expires_in":5,"token_type":"Bearer"}""", "invalid_response")]
    public async Task ClassifiesFailuresWithoutExposingInputOrRetrying(int status, string body, string code)
    {
        var count = 0;
        using var http = new HttpClient(new Handler((_, _) =>
        {
            count++;
            return Task.FromResult(Reply(body, status));
        }));
        var error = await Assert.ThrowsAsync<UaePassException>(() => Client(http).GetUserInfoFromCodeAsync("private-fixture"));
        Assert.Equal(1, count);
        Assert.Equal((code, "token", (int?)status), (error.Code, error.Operation, error.Status));
        Assert.DoesNotContain("fixture-secret", error.ToString());
        Assert.DoesNotContain("private-fixture", error.ToString());
        Assert.Null(error.InnerException);
    }

    [Fact]
    public async Task DoesNotReplayCodeAfterProfileRejection()
    {
        var calls = new List<string>();
        using var http = new HttpClient(new Handler((req, _) =>
        {
            calls.Add(req.RequestUri!.AbsolutePath);
            return Task.FromResult(req.Method == HttpMethod.Post ? Reply(Token) : Reply("forbidden", 401));
        }));
        var error = await Assert.ThrowsAsync<UaePassException>(() => Client(http).GetUserInfoFromCodeAsync("code"));
        Assert.Equal(("rejected", "userinfo", (int?)401), (error.Code, error.Operation, error.Status));
        Assert.Equal(new[] { "/idshub/token", "/idshub/userinfo" }, calls);
    }

    [Theory]
    [InlineData("http://example.test")]
    [InlineData("http://localhost.example")]
    [InlineData("http://127.0.0.1:8000")]
    [InlineData("https:///example.test/callback")]
    [InlineData("https://example.test\\callback")]
    [InlineData("https://example.test/callback\0")]
    [InlineData("https://example.test/callback#fragment")]
    [InlineData("https://secret@example.test/callback")]
    public void RejectsInvalidCallback(string callback) =>
        Assert.Throws<ArgumentException>(() => new UaePassClient(Config with { RedirectUri = callback }));

    [Fact]
    public void RequiresValidCredentialsAndExplicitEnvironment()
    {
        Assert.ThrowsAny<ArgumentException>(() => new UaePassClient(Config with { Environment = (UaePassEnvironment)100 }));
        Assert.Throws<ArgumentException>(() => new UaePassClient(Config with { ClientId = "bad:id" }));
        Assert.Throws<ArgumentException>(() => new UaePassClient(Config with { ClientSecret = " " }));
        var local = Config with { RedirectUri = "http://localhost:8000" };
        _ = new UaePassClient(local);
        Assert.Throws<ArgumentException>(() => new UaePassClient(local with { Environment = UaePassEnvironment.Production }));
    }

    [Fact]
    public async Task RejectsMalformedInputsBeforeSending()
    {
        using var http = new HttpClient(new Handler((_, _) => throw new InvalidOperationException("Unexpected request.")));
        var client = Client(http);
        await Assert.ThrowsAsync<ArgumentException>(() => client.GetUserInfoAsync("badĀtoken"));
        await Assert.ThrowsAsync<ArgumentException>(() => client.ExchangeAuthorizationCodeAsync(" "));
    }

    [Fact]
    public async Task LimitsResponseBytes()
    {
        var json = JsonSerializer.Serialize(new { uuid = "id", custom = new string('x', 256 * 1024) });
        using var http = new HttpClient(new Handler((_, _) => Task.FromResult(Reply(json))));
        var error = await Assert.ThrowsAsync<UaePassException>(() => Client(http).GetUserInfoAsync("token"));
        Assert.Equal(("invalid_response", "userinfo", (int?)200), (error.Code, error.Operation, error.Status));
    }

    private sealed class ProviderBody(bool stall) : Stream
    {
        internal bool Closed { get; private set; }
        internal int BytesRead { get; private set; }
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            if (stall) await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            var count = Math.Min(buffer.Length, 4096);
            if (BytesRead >= 512 * 1024) return 0;
            buffer.Span[..count].Fill((byte)' ');
            BytesRead += count;
            return count;
        }
        protected override void Dispose(bool disposing)
        {
            Closed = true;
            base.Dispose(disposing);
        }
    }

    [Theory]
    [InlineData(false, "invalid_response")]
    [InlineData(true, "timeout")]
    public async Task StopsReadingSlowOrOversizedChunkedResponses(bool stall, string expectedCode)
    {
        var stream = new ProviderBody(stall);
        using var http = new HttpClient(new Handler((_, _) => Task.FromResult(
            new HttpResponseMessage(HttpStatusCode.OK) { Content = new StreamContent(stream) })));
        var error = await Assert.ThrowsAsync<UaePassException>(() => Client(http).ExchangeAuthorizationCodeAsync("code"));
        Assert.Equal((expectedCode, "token", (int?)200), (error.Code, error.Operation, error.Status));
        Assert.True(stream.Closed);
        if (!stall) Assert.InRange(stream.BytesRead, 256 * 1024 + 1, 256 * 1024 + 4096);
    }

    [Fact]
    public async Task SeparatesCallerCancellationFromProviderErrors()
    {
        using var http = new HttpClient(new Handler(async (_, ct) =>
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            throw new InvalidOperationException("Unexpected continuation.");
        }));
        using var cancel = new CancellationTokenSource();
        var exchange = Client(http).ExchangeAuthorizationCodeAsync("code", cancel.Token);
        cancel.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => exchange);
    }
}
