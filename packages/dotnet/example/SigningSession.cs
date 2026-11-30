using Alkhajeh.UaePass.Server;

namespace UaePass.Demo;

internal sealed class SigningSession(string id, string locale, string level, string surface, DateTimeOffset expires)
{
    public string Id { get; } = id;
    public string Locale { get; } = locale;
    public string Level { get; } = level;
    public string Surface { get; } = surface;
    public DateTimeOffset Expires { get; } = expires;
    public byte[]? TokenHash { get; init; }
    public string? State { get; set; }
    public Signer? Profile { get; set; }
    public string? AuthorizationError { get; set; }
    public Task? Authorization { get; set; }

    // Serialize creation, finalization and cleanup for this transaction only.
    public SemaphoreSlim Gate { get; } = new(1);
    public string JobState { get; private set; } = "new";
    public UaePassSigningProcess? Process { get; private set; }
    public string? PdfPath { get; private set; }
    public bool CleanupPending { get; private set; }
    public bool ResultUnavailable { get; private set; }
    public bool FinalizationFailed { get; private set; }
    private ISigningTransaction? client;

    public string AppStatus => JobState switch
    {
        "new" or "starting" or "approved" => "processing",
        "awaiting" => "pending",
        "signed" or "canceled" => JobState,
        _ => "failed"
    };

    public async Task StartAsync(IDemoProvider provider, byte[] sample)
    {
        if (JobState is not ("new" or "start-failed" or "canceled")) return;
        JobState = "starting";
        Process = null;
        try
        {
            client = provider.NewTransaction();
            Process = await client.CreateAsync(sample, Locale, Level);
            JobState = "awaiting";
        }
        catch (Exception error)
        {
            bool retryable = error is UaePassBaseException sdk && (sdk.Operation == "token" ||
                sdk.Code == "invalid_token" || sdk.Code == "rejected" && sdk.Status is 400 or 403 or 413 or 415 or 422);
            JobState = retryable ? "start-failed" : "start-uncertain";
            client = null;
        }
    }

    public async Task CompleteAsync(string directory)
    {
        if (Process is null || client is null) return;
        if (JobState == "awaiting")
        {
            UaePassSigningStatus status;
            try { status = await client.GetStatusAsync(Process.ProcessId); }
            catch { ResultUnavailable = true; return; }
            ResultUnavailable = false;
            if (status != UaePassSigningStatus.Finished)
            {
                JobState = status == UaePassSigningStatus.Canceled ? "canceled" : "failed";
                client = null;
                return;
            }
            JobState = "approved";
        }

        if (JobState == "approved")
        {
            try
            {
                byte[] verified = await client.GetVerifiedPdfAsync(Process.DocumentId, Profile!);
                PdfPath = await StoreVerifiedPdfAsync(directory, verified);
                JobState = "signed";
                FinalizationFailed = false;
                CleanupPending = true;
            }
            catch (UaePassSigningValidationException error) when (error.Code is "signer_unverified" or "verification_failed")
            {
                JobState = error.Code == "signer_unverified" ? "signer-unverified" : "signature-unverified";
                client = null;
                return;
            }
            catch { FinalizationFailed = true; return; }
        }
        await CleanupAsync();
    }

    private static async Task<string> StoreVerifiedPdfAsync(string directory, byte[] pdf)
    {
        string path = Path.Combine(directory, DemoServer.Nonce() + ".pdf");
        var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        using var file = new FileStream(path, options);
        try
        {
            await file.WriteAsync(pdf);
            file.Flush(flushToDisk: true);
            return path;
        }
        catch
        {
            file.Close();
            File.Delete(path);
            throw;
        }
    }

    private async Task CleanupAsync()
    {
        if (!CleanupPending) return;
        try { await client!.DeleteAsync(Process!.ProcessId); }
        catch (UaePassBaseException error) when (error.Operation == "delete" && error.Status == 404) { }
        catch { return; }
        CleanupPending = false;
        client = null;
    }

    public async Task ExpireAsync()
    {
        await CleanupAsync();
        client = null;
        if (PdfPath is not null) File.Delete(PdfPath);
    }
}
