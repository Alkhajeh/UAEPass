using System.Net;

namespace UaePass.Demo;

internal static class Views
{
    private const string Styles = """
        body{background:#f3f6f4;color:#152924;font:1rem/1.6 system-ui,sans-serif;margin:0}
        main{background:white;max-width:48rem;margin:clamp(1rem,5vw,4rem) auto;padding:clamp(1rem,5vw,3rem);border:1px solid #d7e3dd;border-radius:1rem}
        h1{line-height:1.2;margin:0 0 .75rem}a{color:#0b624b}iframe{width:100%;height:25rem;border:1px solid #d7e3dd;border-radius:.5rem}
        button{border:0;border-radius:.5rem;padding:.7rem 1.1rem;background:#075945;color:white;font:inherit;font-weight:600;cursor:pointer}
        form{margin-top:1rem}:focus-visible{outline:3px solid #337ca0;outline-offset:3px}
        """;

    private static Task Page(HttpContext ctx, int status, string html, bool arabic = false)
    {
        string title = arabic ? "التوقيع التجريبي بالهوية الرقمية" : "UAE PASS staging signing";
        ctx.Response.StatusCode = status;
        ctx.Response.ContentType = "text/html; charset=utf-8";
        return ctx.Response.WriteAsync($"""
            <!doctype html><html lang="{(arabic ? "ar" : "en")}" dir="{(arabic ? "rtl" : "ltr")}">
            <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
            <title>{title}</title><style>{Styles}</style><main><h1>{title}</h1>{html}</main></html>
            """);
    }

    public static Task ErrorAsync(HttpContext ctx, int status, string message) => Page(ctx, status,
        $"<p>{WebUtility.HtmlEncode(message)}</p><p><a href=\"/signing\">Return to signing</a></p>");

    public static Task HomeAsync(HttpContext ctx, SigningSession? session, bool arabic, string? notice)
    {
        string T(string en, string ar) => arabic ? ar : en;
        static string Form(string action, string label) => $"<form method=\"post\" action=\"/signing/{action}\"><button>{label}</button></form>";
        static string Status(string message) => $"<p role=\"status\">{message}</p>";
        string html;
        // Only literals and localized UI strings reach the template. Identity and query values are never rendered.
        if (session?.Profile is null)
        {
            html = arabic ? "<a href=\"/signing\" lang=\"en\">English</a>" : "<a href=\"/signing?locale=ar\" lang=\"ar\">العربية</a>";
            html += notice switch
            {
                "canceled" => Status(T("Sign-in was canceled.", "تم إلغاء تسجيل الدخول.")),
                "error" => Status(T("UAE PASS sign-in could not be completed.", "تعذّر إكمال تسجيل الدخول بالهوية الرقمية.")),
                _ => ""
            };
            html += "<p>" + T("Sign in to review a synthetic PDF and test qualified signing.",
                "سجّل الدخول لمراجعة مستند تجريبي واختبار التوقيع المؤهل.") + "</p>" +
                Form(arabic ? "login?locale=ar" : "login", T("Sign in with UAE PASS", "تسجيل الدخول بالهوية الرقمية"));
        }
        else if (!session.Profile.Eligible("qualified"))
        {
            string message = session.Profile.UserType == "SOP2"
                ? T("Your UAE PASS signature is not qualified. Follow the steps in the UAE PASS app to upgrade your account.", "توقيعك بالهوية الرقمية غير مؤهل. اتّبع تعليمات التطبيق لترقية حسابك.")
                : T("Use an SOP3 staging account with a verified Emirates ID and a qualified certificate.", "استخدم حسابًا تجريبيًا من المستوى الثالث مع هوية إماراتية موثقة وشهادة توقيع مؤهلة.");
            html = $"<p>{message}</p>" + Form("login", T("Sign in again", "إعادة تسجيل الدخول"));
        }
        else if (session.JobState == "new")
        {
            html = $"<p>{T("Review the synthetic PDF before continuing to UAE PASS.", "راجع المستند التجريبي قبل المتابعة إلى الهوية الرقمية.")}</p>" +
                $"<iframe title=\"{T("Synthetic PDF for review", "مستند تجريبي للمراجعة")}\" src=\"/signing/review.pdf\"></iframe>" +
                $"<p><a href=\"/signing/review.pdf\">{T("Open the sample PDF", "فتح المستند التجريبي")}</a></p>" +
                Form("start", T("Sign with UAE PASS", "التوقيع بالهوية الرقمية"));
        }
        else
        {
            string newSession = Form("login", T("Start a new signing session", "بدء جلسة توقيع جديدة"));
            string pending = session.FinalizationFailed
                ? T("The signed PDF could not be verified. Check the result again.", "تعذّر التحقق من المستند الموقّع. تحقّق من النتيجة مرة أخرى.")
                : session.ResultUnavailable
                    ? T("The signing result is unavailable. Check again after approval.", "نتيجة التوقيع غير متاحة. تحقّق منها بعد الموافقة.")
                    : T("Complete or cancel the hosted signing request, then check its result.", "أكمل طلب التوقيع أو ألغِه في الهوية الرقمية، ثم تحقّق من النتيجة.");
            html = session.JobState switch
            {
                "signed" => Status(T("Signed PDF verified.", "تم التحقق من المستند الموقّع.")) +
                    $"<p><a href=\"/signing/download.pdf\">{T("Download the signed PDF", "تنزيل المستند الموقّع")}</a></p>" +
                    (session.CleanupPending ? Form("check", T("Retry cleanup", "إعادة محاولة الحذف")) : "") + newSession,
                "canceled" => Status(T("Signing was canceled.", "تم إلغاء التوقيع.")) + Form("start", T("Start again", "البدء من جديد")),
                "failed" => Status(T("UAE PASS did not produce a signed PDF.", "تعذّر الحصول على مستند موقّع من الهوية الرقمية.")) + newSession,
                "signer-unverified" => Status(T("The verified signature could not be matched to the signed-in account.", "تعذّرت مطابقة التوقيع مع الحساب المستخدم لتسجيل الدخول.")) + newSession,
                "signature-unverified" => Status(T("The signed PDF did not pass signature verification.", "تعذّر التحقق من توقيع المستند.")) + newSession,
                "start-failed" => Status(T("Signing has yet to start.", "لم تبدأ عملية التوقيع.")) + Form("start", T("Try again", "إعادة المحاولة")),
                "start-uncertain" => Status(T("The signing request could not be confirmed. Reconcile it with UAE PASS before starting again.",
                    "تعذّر تأكيد طلب التوقيع. تحقّق من حالته لدى الهوية الرقمية قبل البدء من جديد.")),
                _ => Status(pending) + (session.JobState == "awaiting" ? Form("start", T("Return to UAE PASS", "العودة إلى الهوية الرقمية")) : "") +
                    Form("check", T("Check signing result", "التحقّق من نتيجة التوقيع"))
            };
        }
        return Page(ctx, 200, html, arabic);
    }
}
