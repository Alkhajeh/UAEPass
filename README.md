# UAE PASS SDKs

Use each SDK independently. The Flutter SDK provides UAE PASS sign-in and opens signing approval. The Node.js and .NET SDKs handle authorization code exchange, qualified and advanced PDF signing, and signature verification on the backend.

## SDKs

| SDK | Supported platforms | Get started |
| --- | --- | --- |
| Flutter | Android, iOS, Web | [Integration guide](packages/flutter/README.md) · [Example app](packages/flutter/example/README.md) |
| Node.js | Backend, Node.js 22+ | [Integration guide](packages/node/README.md) · [PDF signing demo](packages/node/example/README.md#browser-signing-demo) |
| .NET | Backend, .NET 10+ | [Integration guide](packages/dotnet/README.md) · [ASP.NET Core staging demo](packages/dotnet/example/README.md) |

To try sign-in and document signing locally with synthetic accounts, run the standalone browser playground. [UAE PASS Simulator](testing/uaepass-simulator/README.md)

## Optional end-to-end staging demo

Run the Flutter example with either staging server to try sign-in with code exchange or sign a sample PDF. [.NET server setup](packages/dotnet/example/README.md) · [Node server setup](packages/node/example/README.md) · [Flutter backend setup](packages/flutter/example/README.md#optional-backend-exchange)
