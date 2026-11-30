using System.Net;
using System.Text;
using System.Text.Json;

namespace Alkhajeh.UaePass.Server.Tests;

public sealed class ProviderTransportTests
{
    [Fact]
    public async Task AcceptsUtf8BomAndNestedExtensionClaims()
    {
        // A BOM is consumed by the Node SDK's TextDecoder. A profile's extensions are arbitrary JSON.
        string json = """{"uuid":"id","extension":""" + new string('[', 80) + "1" + new string(']', 80) + "}";
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new ByteArrayContent([.. Encoding.UTF8.GetPreamble(), .. Encoding.UTF8.GetBytes(json)])
        };
        var profile = UaePassUserInfo.Parse(await ProviderTransport.ReadJsonAsync(response, default));
        Assert.Equal("id", profile.Uuid);
        var nested = profile.Claims["extension"];
        for (var i = 0; i < 80; i++) nested = nested[0];
        Assert.Equal(1, nested.GetInt32());
    }

    [Fact]
    public async Task RejectsInvalidUtf8InUnknownProperties()
    {
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new ByteArrayContent([.. "{\"uuid\":\"id\",\"extension\":\""u8, 0xff, .. "\"}"u8])
        };
        await Assert.ThrowsAsync<DecoderFallbackException>(() => ProviderTransport.ReadJsonAsync(response, default));
    }

    private sealed class OfflineHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) =>
            throw new HttpRequestException("A sensitive URL " + request.RequestUri);
    }

    [Fact]
    public async Task SanitizesTransportFailureBeforeHeaders()
    {
        using var http = new HttpClient(new OfflineHandler());
        var transport = new ProviderTransport(new Uri("https://stg-id.uaepass.ae"), http);
        var client = new UaePassClient(new(UaePassEnvironment.Staging, "client", "secret", "https://example.test"), transport);
        var error = await Assert.ThrowsAsync<UaePassException>(() => client.ExchangeAuthorizationCodeAsync("fixture-code"));
        Assert.Equal("unavailable", error.Code);
        Assert.Equal("token", error.Operation);
        Assert.Null(error.Status);
        Assert.Null(error.InnerException);
        Assert.DoesNotContain("fixture-code", error.ToString());
    }
}
