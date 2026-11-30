using Alkhajeh.UaePass.Server;

namespace UaePass.Demo;

internal interface IDemoProvider
{
    string ClientId { get; }
    Task<Signer> ExchangeAsync(string code, bool browser);
    ISigningTransaction NewTransaction();
}

internal interface ISigningTransaction
{
    Task<UaePassSigningProcess> CreateAsync(byte[] sample, string locale, string level);
    Task<UaePassSigningStatus> GetStatusAsync(string processId);
    Task<byte[]> GetVerifiedPdfAsync(string documentId, Signer signer);
    Task DeleteAsync(string processId);
}

internal sealed class StagingProvider : IDemoProvider
{
    public string ClientId { get; }
    private readonly UaePassClient browserClient;
    private readonly UaePassClient flutterClient;
    private readonly UaePassSigningConfig signingConfig;
    private readonly UaePassSigningValidationClient validation;

    public StagingProvider(IConfiguration config)
    {
        // These defaults are the published public sandbox credentials.
        ClientId = config["UAEPASS_CLIENT_ID"] ?? "sandbox_stage";
        string secret = config["UAEPASS_CLIENT_SECRET"] ?? "sandbox_stage";
        string signingId = config["UAEPASS_SIGNING_CLIENT_ID"] ?? "sandbox_stage";
        string signingSecret = config["UAEPASS_SIGNING_CLIENT_SECRET"] ?? "sandbox_stage";
        const UaePassEnvironment stage = UaePassEnvironment.Staging;
        browserClient = new(new(stage, ClientId, secret, DemoServer.Origin + "/signing/auth/callback"));
        flutterClient = new(new(stage, ClientId, secret, config["UAEPASS_REDIRECT_URI"] ?? "https://localhost:8000"));
        signingConfig = new(stage, signingId, signingSecret, DemoServer.Origin + "/signing/finish");
        validation = new(new(stage, signingId, signingSecret));
    }

    public async Task<Signer> ExchangeAsync(string code, bool browser)
    {
        var profile = await (browser ? browserClient : flutterClient).GetUserInfoFromCodeAsync(code);
        return new(profile.Uuid, profile.Idn, profile.UserType);
    }

    public ISigningTransaction NewTransaction() => new Transaction(new(signingConfig), validation);

    private sealed class Transaction(UaePassSigningClient client, UaePassSigningValidationClient validation)
        : ISigningTransaction
    {
        public Task<UaePassSigningProcess> CreateAsync(byte[] sample, string locale, string level) =>
            client.CreateProcessAsync(new(sample, "staging-test.pdf",
                new("Sign1", new(null, new(72, 72, 320, 96)), UaePassSignatureAppearance.SignerAndDateTime),
                locale, level == "advanced" ? UaePassSignatureLevel.Advanced : UaePassSignatureLevel.Qualified));

        public async Task<UaePassSigningStatus> GetStatusAsync(string processId) =>
            (await client.GetProcessResultAsync(processId)).Status;

        public async Task<byte[]> GetVerifiedPdfAsync(string documentId, Signer signer)
        {
            byte[] signed = await client.DownloadSignedPdfAsync(documentId);
            var result = await validation.FinalizeSignedPdfAsync(signed,
                new("Sign1", (subject, _) => ValueTask.FromResult(signer.Matches(subject))));
            return result.Pdf;
        }

        public Task DeleteAsync(string processId) => client.DeleteProcessAsync(processId);

    }
}
