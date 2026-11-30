using UaePass.Demo;

var builder = WebApplication.CreateBuilder(args);
// Framework request logs can include the query string on the OAuth return.
builder.Logging.ClearProviders();
builder.WebHost.ConfigureKestrel(options => options.Listen(System.Net.IPAddress.Loopback, 8787));
using var sample = typeof(DemoServer).Assembly.GetManifestResourceStream("staging-test.pdf")!;
using var buffer = new MemoryStream();
sample.CopyTo(buffer);
var provider = new StagingProvider(builder.Configuration);
await using var demo = new DemoServer(provider, buffer.ToArray(), TimeProvider.System);
await using var app = builder.Build();
app.Run(demo.HandleAsync);
try
{
    await app.StartAsync();
}
catch (IOException error) when (error.InnerException is Microsoft.AspNetCore.Connections.AddressInUseException)
{
    Console.Error.WriteLine("Port 8787 is already in use.");
    return 1;
}
Console.WriteLine("UAE PASS signing demo at http://localhost:8787/signing");
await app.WaitForShutdownAsync();
return 0;
