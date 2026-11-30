using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace UaePass.Demo;

internal sealed partial class DemoServer
{
    private static readonly Regex TransactionPath = new(@"\A/signing/app/transactions/([A-Za-z0-9_-]{32})(?:/(check|pdf))?\z");
    private static readonly Regex Bearer = new(@"\ABearer ([A-Za-z0-9_-]{32})\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private async Task AuthorizeAsync(SigningSession session, string code)
    {
        try
        {
            var profile = await provider.ExchangeAsync(code, browser: false);
            if (profile.Eligible(session.Level)) session.Profile = profile;
            else session.AuthorizationError = "ineligible";
        }
        catch { session.AuthorizationError = "invalid_authorization"; }
    }

    private async Task AppAsync(HttpContext ctx)
    {
        var req = ctx.Request;
        if ((req.Host.Value != "localhost:8787" && req.Host.Value != LoopbackHost(ctx)) ||
            (req.Headers.ContainsKey("Origin") && req.Headers.Origin != WebOrigin))
        {
            await AppError(ctx, 403, "invalid_origin");
            return;
        }
        var path = TransactionPath.Match(req.Path.Value!);
        if (!path.Success) { await AppError(ctx, 404, "unavailable"); return; }
        var bearer = Bearer.Match(req.Headers.Authorization.ToString());
        if (!bearer.Success) { await AppError(ctx, 401, "missing_transaction_token"); return; }

        string id = path.Groups[1].Value;
        string action = path.Groups[2].Value;
        byte[] hash = SHA256.HashData(Encoding.ASCII.GetBytes(bearer.Groups[1].Value));
        bool starting = req.Method == "PUT" && action == "";
        string? level = Query(ctx, "level"), locale = Query(ctx, "locale"), code = null;
        string surface = Query(ctx, "return") == "web" ? "web" : "native";
        if (starting)
        {
            if (req.Query.ContainsKey("level") && level is not ("qualified" or "advanced"))
            { await AppError(ctx, 400, "invalid_level"); return; }
            if (req.Query.ContainsKey("locale") && locale is not ("ar" or "en"))
            { await AppError(ctx, 400, "invalid_locale"); return; }
            if (req.Headers.ContainsKey("Content-Type"))
            {
                if (!IsJson(req)) { await AppError(ctx, 415, "invalid_authorization"); return; }
                code = await ReadCodeAsync(req);
                if (code is null) { await AppError(ctx, 400, "invalid_authorization"); return; }
            }
        }

        await ExpireIfNeededAsync(transactions, id);
        SigningSession? session;
        (int Status, string Error)? rejection = null;
        lock (sync)
        {
            session = transactions.GetValueOrDefault(id);
            if (session is not null && (!Live(session) || !CryptographicOperations.FixedTimeEquals(session.TokenHash!, hash)))
                rejection = (404, "unavailable");
            else if (session is null)
            {
                if (!starting) rejection = (404, "unavailable");
                else if (code is null) rejection = (404, "authorization_required");
                else if (transactions.Count >= 100) rejection = (503, "unavailable");
                else
                {
                    session = new(id, locale ?? "en", level ?? "qualified", surface, clock.GetUtcNow().AddHours(1)) { TokenHash = hash };
                    transactions.Add(id, session);
                    session.Authorization = AuthorizeAsync(session, code);
                }
            }
        }
        if (rejection is { } error) { await AppError(ctx, error.Status, error.Error); return; }
        if (!await session!.Gate.WaitAsync(0))
        {
            if (req.Method == "GET" && action == "pdf" && session.PdfPath is null)
            { await AppError(ctx, 404, "unavailable"); return; }
            if (req.Method == "POST" && action == "check" && session.JobState != "new")
            { await Json(ctx, 200, new { status = session.AppStatus, signatureLevel = session.Level }); return; }
            await session.Gate.WaitAsync();
        }
        try
        {
            if (!Live(session)) { await AppError(ctx, 404, "unavailable"); return; }
            if (starting)
            {
                if (level is not null && level != session.Level) { await AppError(ctx, 409, "level_conflict"); return; }
                if (locale is not null && locale != session.Locale) { await AppError(ctx, 409, "locale_conflict"); return; }
                if (surface != session.Surface) { await AppError(ctx, 409, "surface_conflict"); return; }
                await session.Authorization!;
                if (session.AuthorizationError is { } authError)
                { await AppError(ctx, authError == "ineligible" ? 403 : 400, authError); return; }
                if (session.JobState != "canceled") await session.StartAsync(provider, sample);
                if (session.JobState is "start-failed" or "start-uncertain")
                { await AppError(ctx, 502, session.JobState); return; }
                var payload = new Dictionary<string, string>
                {
                    ["transactionId"] = id,
                    ["status"] = session.AppStatus,
                    ["signatureLevel"] = session.Level
                };
                if (session.JobState == "awaiting")
                {
                    payload["approvalUri"] = session.Process!.ApprovalUrl;
                    payload["finishCallbackUri"] = Origin + "/signing/finish";
                }
                await Json(ctx, 200, payload);
            }
            else if (req.Method == "POST" && action == "check" && session.JobState != "new")
            {
                await session.CompleteAsync(directory);
                await Json(ctx, 200, new { status = session.AppStatus, signatureLevel = session.Level });
            }
            else if (req.Method == "GET" && action == "pdf" && session.PdfPath is not null)
                await PdfAsync(ctx, await File.ReadAllBytesAsync(session.PdfPath), download: true);
            else await AppError(ctx, 404, "unavailable");
        }
        finally { session.Gate.Release(); }
    }
}
