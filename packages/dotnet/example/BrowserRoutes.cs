using Microsoft.AspNetCore.WebUtilities;

namespace UaePass.Demo;

internal sealed partial class DemoServer
{
    private static void SetCookie(HttpContext ctx, string id, TimeSpan lifetime) =>
        ctx.Response.Cookies.Append(CookieName, id, new CookieOptions
        {
            Path = "/signing",
            Secure = true,
            HttpOnly = true,
            SameSite = SameSiteMode.Lax,
            MaxAge = lifetime
        });

    private async Task LoginAsync(HttpContext ctx, SigningSession? previous)
    {
        if (previous is not null)
        {
            if (!await previous.Gate.WaitAsync(0)) { Redirect(ctx, "/signing"); return; }
            try
            {
                if (previous.CleanupPending || previous.JobState is "awaiting" or "approved" or "start-uncertain")
                { Redirect(ctx, "/signing"); return; }
                lock (sync) sessions.Remove(previous.Id);
                await previous.ExpireAsync();
            }
            finally { previous.Gate.Release(); }
        }
        string locale = (Query(ctx, "locale") ?? (previous?.Profile is not null ? previous.Locale : null)) == "ar" ? "ar" : "en";
        var session = new SigningSession(Nonce(), locale, "qualified", "browser", clock.GetUtcNow().AddMinutes(10)) { State = Nonce() };
        bool added;
        lock (sync)
        {
            added = sessions.Count < 100;
            if (added) sessions.Add(session.Id, session);
        }
        if (!added) { await Views.ErrorAsync(ctx, 503, "Too many staging sessions. Try again later."); return; }
        SetCookie(ctx, session.Id, TimeSpan.FromMinutes(10));
        Redirect(ctx, QueryHelpers.AddQueryString("https://stg-id.uaepass.ae/idshub/authorize", new Dictionary<string, string?>
        {
            ["client_id"] = provider.ClientId,
            ["redirect_uri"] = Origin + "/signing/auth/callback",
            ["response_type"] = "code",
            ["scope"] = "urn:uae:digitalid:profile:general",
            ["state"] = session.State,
            ["ui_locales"] = locale,
            ["acr_values"] = "urn:safelayer:tws:policies:authentication:level:low"
        }));
    }

    private async Task CallbackAsync(HttpContext ctx, SigningSession? session)
    {
        bool valid;
        lock (sync)
        {
            valid = session is not null && sessions.GetValueOrDefault(session.Id) == session && Live(session)
                && Equal(session.State, Query(ctx, "state"));
            if (valid) session!.State = null;
        }
        if (!valid) { await Views.ErrorAsync(ctx, 403, "Sign-in could not be correlated."); return; }
        string notice = "/signing?" + (session!.Locale == "ar" ? "locale=ar&" : "") + "notice=";
        var query = ctx.Request.Query;
        if (Query(ctx, "code") is not string code || query.ContainsKey("error"))
        {
            bool canceled = !query.ContainsKey("code") && Query(ctx, "error") is
                ("invalid_request" or "login_required" or "access_denied" or "cancelledOnApp");
            lock (sync) sessions.Remove(session.Id);
            Redirect(ctx, notice + (canceled ? "canceled" : "error"));
            return;
        }
        Signer? signer;
        try { signer = await provider.ExchangeAsync(code, browser: true); }
        catch { signer = null; }
        lock (sync)
        {
            if (!sessions.Remove(session.Id)) { Redirect(ctx, "/signing"); return; }
            if (!Live(session) || signer is null) { Redirect(ctx, notice + "error"); return; }
            var authenticated = new SigningSession(Nonce(), session.Locale, "qualified", "browser", clock.GetUtcNow().AddHours(1))
            { Profile = signer };
            sessions.Add(authenticated.Id, authenticated);
            SetCookie(ctx, authenticated.Id, TimeSpan.FromHours(1));
        }
        Redirect(ctx, "/signing");
    }

    private async Task BrowserAsync(HttpContext ctx)
    {
        var req = ctx.Request;
        var route = (req.Method, req.Path.Value);
        string? cookie = req.Cookies[CookieName];
        await ExpireIfNeededAsync(sessions, cookie);
        SigningSession? session;
        lock (sync)
        {
            session = cookie is null ? null : sessions.GetValueOrDefault(cookie);
            if (session is not null && !Live(session)) session = null;
        }
        switch (route)
        {
            case ("GET", "/"): Redirect(ctx, "/signing"); return;
            case ("POST", "/signing/login"): await LoginAsync(ctx, session); return;
            case ("GET", "/signing/auth/callback"): await CallbackAsync(ctx, session); return;
            case ("GET", "/signing/finish"):
                string? processId = Query(ctx, "signer_process_id");
                SigningSession? web;
                lock (sync) web = processId is null ? null : transactions.Values.FirstOrDefault(
                    t => Live(t) && t.Surface == "web" && t.Process?.ProcessId == processId);
                if (web is not null) { Redirect(ctx, WebOrigin + "/?signing=return&transaction=" + web.Id); return; }
                break;
        }

        // During provider finalization a download is unavailable and a second result check
        // can return immediately. Waiting here would block both requests on a slow transfer.
        if (session is not null && !await session.Gate.WaitAsync(0))
        {
            if (route == ("GET", "/signing/download.pdf") && session.PdfPath is null)
            {
                await Views.ErrorAsync(ctx, 404, "This signing page is unavailable.");
                return;
            }
            if (route == ("POST", "/signing/check") && session.Process is not null ||
                route == ("GET", "/signing/finish") && session.Process is not null &&
                session.Process.ProcessId == Query(ctx, "signer_process_id"))
            {
                Redirect(ctx, "/signing");
                return;
            }
            await session.Gate.WaitAsync();
        }
        try
        {
            bool accessible;
            lock (sync) accessible = session is not null && Live(session) && sessions.GetValueOrDefault(session.Id) == session;
            var current = accessible ? session : null;
            switch (route)
            {
                case ("GET", "/signing"):
                    ctx.Response.Headers["Referrer-Policy"] = "same-origin";
                    string? locale = current?.Profile is not null ? current.Locale : Query(ctx, "locale");
                    await Views.HomeAsync(ctx, current, locale == "ar", Query(ctx, "notice"));
                    return;
                case ("GET", "/signing/review.pdf") when current?.Profile?.Eligible("qualified") == true:
                    await PdfAsync(ctx, sample, download: false);
                    return;
                case ("POST", "/signing/start") when current?.Profile?.Eligible("qualified") == true:
                    await current.StartAsync(provider, sample);
                    Redirect(ctx, current.JobState == "awaiting" ? current.Process!.ApprovalUrl : "/signing");
                    return;
                case ("GET", "/signing/finish"):
                    if (current?.Process is null || current.Process.ProcessId != Query(ctx, "signer_process_id"))
                    { await Views.ErrorAsync(ctx, 403, "The signing return could not be correlated."); return; }
                    await current.CompleteAsync(directory);
                    Redirect(ctx, "/signing");
                    return;
                case ("POST", "/signing/check") when current?.Process is not null:
                    await current.CompleteAsync(directory);
                    Redirect(ctx, "/signing");
                    return;
                case ("GET", "/signing/download.pdf") when current?.PdfPath is not null:
                    await PdfAsync(ctx, await File.ReadAllBytesAsync(current.PdfPath), download: true);
                    return;
                default: await Views.ErrorAsync(ctx, 404, "This signing page is unavailable."); return;
            }
        }
        finally { session?.Gate.Release(); }
    }
}
