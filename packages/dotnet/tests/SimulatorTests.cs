using System.Diagnostics;
using System.Text.Json;
using UaePass.Demo;

namespace Alkhajeh.UaePass.Server.Tests;

public class SimulatorTests
{
    [Theory]
    [InlineData("sop3", "approve", UaePassSignatureLevel.Qualified, "en")]
    [InlineData("sop2", "approve", UaePassSignatureLevel.Advanced, "ar")]
    [InlineData("sop3", "cancel", UaePassSignatureLevel.Qualified, "en")]
    public async Task SignInAndSignOverHttp(string persona, string decision, UaePassSignatureLevel level, string locale)
    {
        string project = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../.."));
        var start = new ProcessStartInfo("node") { RedirectStandardInput = true, RedirectStandardOutput = true };
        start.ArgumentList.Add(Path.Combine(project, "simulator-browser.mjs"));
        start.ArgumentList.Add(persona);
        start.ArgumentList.Add(decision);
        using var browser = Process.Start(start)!;
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(45));
        var ct = deadline.Token;
        try
        {
            var setup = await browser.StandardOutput.ReadLineAsync(ct)
                ?? throw new InvalidOperationException("Simulator failed to start. Build it with npm ci and npm run build.");
            using var json = JsonDocument.Parse(setup);
            var root = json.RootElement;
            var config = root.GetProperty("registration");
            var auth = config.GetProperty("auth");
            var sign = config.GetProperty("signing");
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false });
            var transport = new ProviderTransport(new Uri(root.GetProperty("origin").GetString()!), http);
            const UaePassEnvironment env = UaePassEnvironment.Staging;
            var client = new UaePassClient(new(env, Text(auth, "clientId"), Text(auth, "clientSecret"), Text(auth, "redirectUri")), transport);
            var signing = new UaePassSigningClient(new(env, Text(sign, "clientId"), Text(sign, "clientSecret"), Text(sign, "finishCallbackUrl")), transport);
            var validation = new UaePassSigningValidationClient(new(env, Text(sign, "clientId"), Text(sign, "clientSecret")), transport);
            var profile = await client.GetUserInfoFromCodeAsync(Text(root, "code"), ct);
            Assert.Equal(persona.ToUpperInvariant(), profile.UserType);
            var signer = new Signer(profile.Uuid, profile.Idn, profile.UserType);
            var job = await signing.CreateProcessAsync(new(root.GetProperty("pdf").GetBytesFromBase64(),
                "sample.pdf", new("Sign1"), locale, level), ct);
            await browser.StandardInput.WriteLineAsync(job.ApprovalUrl);
            var returned = await browser.StandardOutput.ReadLineAsync(ct);
            var result = await signing.GetProcessResultAsync(job.ProcessId, ct);
            if (decision == "cancel")
            {
                Assert.Equal("canceled", returned);
                Assert.Equal(UaePassSigningStatus.Canceled, result.Status);
            }
            else
            {
                Assert.Equal("finished", returned);
                Assert.Equal(UaePassSigningStatus.Finished, result.Status);
                var pdf = await signing.DownloadSignedPdfAsync(job.DocumentId, ct);
                var verified = await validation.FinalizeSignedPdfAsync(pdf, new("Sign1",
                    (subject, _) => ValueTask.FromResult(signer.Matches(subject))), ct);
                Assert.Equal("Sign1", verified.Signature.SignatureFieldName);
                Assert.True(verified.Pdf.AsSpan().StartsWith("%PDF-"u8));
            }
            await signing.DeleteProcessAsync(job.ProcessId, ct);
            await browser.StandardInput.WriteLineAsync("done");
            browser.StandardInput.Close();
            await browser.WaitForExitAsync(ct);
            Assert.Equal(0, browser.ExitCode);
        }
        finally
        {
            if (!browser.HasExited) browser.Kill(entireProcessTree: true);
        }
    }

    private static string Text(JsonElement data, string name) => data.GetProperty(name).GetString()!;
}
