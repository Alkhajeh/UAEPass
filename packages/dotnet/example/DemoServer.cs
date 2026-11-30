using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Alkhajeh.UaePass.Server;
using Microsoft.AspNetCore.WebUtilities;

namespace UaePass.Demo;

internal sealed partial class DemoServer : IAsyncDisposable
{
    public const string Origin = "http://localhost:8787";
    private const string WebOrigin = "http://localhost:8000";
    private const string CookieName = "uaepass_signing_session";
    private readonly IDemoProvider provider;
    private readonly byte[] sample;
    private readonly TimeProvider clock;
    private readonly object sync = new();
    private readonly Dictionary<string, SigningSession> sessions = new(StringComparer.Ordinal);
    private readonly Dictionary<string, SigningSession> transactions = new(StringComparer.Ordinal);
    private readonly string directory = Directory.CreateTempSubdirectory("uaepass-demo-").FullName;
    private readonly PeriodicTimer timer;
    private readonly Task sweep;

    public DemoServer(IDemoProvider provider, byte[] sample, TimeProvider clock)
    {
        this.provider = provider;
        this.sample = sample;
        this.clock = clock;
        timer = new PeriodicTimer(TimeSpan.FromMinutes(1), clock);
        sweep = SweepAsync();
    }

    public static string Nonce() => WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(24));
    private bool Live(SigningSession session) => session.Expires > clock.GetUtcNow();
    private static bool Equal(string? a, string? b) =>
        a is not null && b is not null && b.Length == 32 && CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));
    private static string? Query(HttpContext ctx, string name) =>
        ctx.Request.Query.TryGetValue(name, out var values) && values.Count == 1 &&
        !string.IsNullOrEmpty(values[0]) ? values[0] : null;

    public async Task HandleAsync(HttpContext ctx)
    {
        ctx.Response.Headers.CacheControl = "no-store";
        try
        {
            if (ctx.Request.Path.Value == "/auth/uaepass" && !ctx.Request.QueryString.HasValue)
            {
                await ExchangeAsync(ctx);
                return;
            }
            ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
            ctx.Response.Headers.XContentTypeOptions = "nosniff";
            ctx.Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; frame-ancestors 'self'; form-action 'self' https://stg-id.uaepass.ae https://stg-ids.uaepass.ae https://stg.uaepass.ae; base-uri 'none'";
            if (ctx.Request.Path.Value?.StartsWith("/signing/app/", StringComparison.Ordinal) == true)
            {
                await AppAsync(ctx);
                return;
            }
            if (ctx.Request.Host.Value != "localhost:8787" ||
                (ctx.Request.Method == "POST" && ctx.Request.Headers.Origin != Origin))
            {
                ctx.Response.StatusCode = 403;
                return;
            }
            await BrowserAsync(ctx);
        }
        catch (Exception) when (!ctx.Response.HasStarted)
        {
            await Views.ErrorAsync(ctx, 502, "The local signing demo could not complete the request.");
        }
    }

    private static async Task<string?> ReadCodeAsync(HttpRequest request)
    {
        const int limit = 4096;
        if (request.ContentLength > limit) return null;
        byte[] bytes = new byte[limit + 1];
        int count = await request.Body.ReadAtLeastAsync(bytes, bytes.Length, throwOnEndOfStream: false);
        if (count > limit) return null;
        try
        {
            using var json = JsonDocument.Parse(bytes.AsMemory(0, count));
            if (json.RootElement.ValueKind == JsonValueKind.Object && json.RootElement.TryGetProperty("code", out var code) &&
                code.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(code.GetString())) return code.GetString();
        }
        catch (JsonException) { }
        return null;
    }

    private static bool IsJson(HttpRequest request) =>
        string.Equals(request.ContentType?.Split(';')[0].Trim(), "application/json", StringComparison.OrdinalIgnoreCase);

    private static Task Json(HttpContext ctx, int status, object data)
    {
        ctx.Response.StatusCode = status;
        return ctx.Response.WriteAsJsonAsync(data);
    }

    private static Task AppError(HttpContext ctx, int status, string error) => Json(ctx, status, new { error });

    private static void Redirect(HttpContext ctx, string location)
    {
        ctx.Response.StatusCode = 303;
        ctx.Response.Headers.Location = location;
    }

    private static async Task PdfAsync(HttpContext ctx, byte[] pdf, bool download)
    {
        ctx.Response.ContentType = "application/pdf";
        ctx.Response.ContentLength = pdf.Length;
        ctx.Response.Headers.ContentDisposition = download
            ? "attachment; filename=\"signed-staging-test.pdf\"" : "inline; filename=\"staging-test.pdf\"";
        await ctx.Response.Body.WriteAsync(pdf);
    }

    private static string LoopbackHost(HttpContext ctx) => "127.0.0.1:" + ctx.Connection.LocalPort;

    private async Task ExchangeAsync(HttpContext ctx)
    {
        int status;
        if (ctx.Request.Host.Value != LoopbackHost(ctx)) status = 403;
        else if (ctx.Request.Method != "POST")
        {
            status = 405;
            ctx.Response.Headers.Allow = "POST";
        }
        else if (!IsJson(ctx.Request)) status = 415;
        else if (await ReadCodeAsync(ctx.Request) is not string code) status = 400;
        else
        {
            try { await provider.ExchangeAsync(code, browser: false); status = 200; }
            catch (UaePassBaseException ex) { status = ex.Code switch { "invalid_grant" => 400, "timeout" => 504, _ => 502 }; }
            catch { status = 502; }
        }
        await Json(ctx, status, new { ok = status == 200 });
    }

    private async Task SweepAsync()
    {
        while (await timer.WaitForNextTickAsync()) await SweepStoreAsync(expireAll: false);
    }

    private async Task ExpireAsync(Dictionary<string, SigningSession> store, SigningSession entry)
    {
        await entry.Gate.WaitAsync();
        try
        {
            lock (sync)
                if (store.GetValueOrDefault(entry.Id) != entry) return;
            if (entry.Authorization is not null) await entry.Authorization;
            await entry.ExpireAsync();
            lock (sync) store.Remove(entry.Id);
        }
        finally { entry.Gate.Release(); }
    }

    private async Task ExpireIfNeededAsync(Dictionary<string, SigningSession> store, string? id)
    {
        if (id is null) return;
        SigningSession? entry;
        lock (sync) entry = store.GetValueOrDefault(id);
        if (entry is not null && !Live(entry)) await ExpireAsync(store, entry);
    }

    private async Task SweepStoreAsync(bool expireAll)
    {
        foreach (var store in new[] { sessions, transactions })
        {
            SigningSession[] expired;
            lock (sync) expired = store.Values.Where(s => expireAll || !Live(s)).ToArray();
            foreach (var entry in expired) await ExpireAsync(store, entry);
        }
    }

    public async ValueTask DisposeAsync()
    {
        timer.Dispose();
        await sweep;
        await SweepStoreAsync(expireAll: true);
        Directory.Delete(directory, recursive: true);
    }
}
