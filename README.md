# UAE PASS SDKs

Use each SDK independently. The Flutter and React Native SDKs provide UAE PASS sign-in, facial transaction confirmation and signing approvals. The Node.js and .NET SDKs handle authorization code exchange, Emirates ID matching for face verification, qualified and advanced PDF signing, and signature verification on the backend.

## SDKs

| SDK | Package | Supported platforms | Get started |
| --- | --- | --- | --- |
| Flutter | [uaepass](https://pub.dev/packages/uaepass) | Android, iOS, Web | [Integration guide](packages/flutter/README.md) · [Example app](packages/flutter/example/README.md) |
| React Native | `@alkhajeh/uaepass-react-native` | Android, iOS | [Integration guide](packages/react-native/README.md) · [Example app](packages/react-native/example/README.md) |
| Node.js | [@alkhajeh/uaepass-server](https://www.npmjs.com/package/@alkhajeh/uaepass-server) | Backend, Node.js 22+ | [Integration guide](packages/node/README.md) · [PDF signing demo](packages/node/example/README.md#browser-signing-demo) |
| .NET | Not yet published | Backend, .NET 10+ | [Integration guide](packages/dotnet/README.md) · [ASP.NET Core staging demo](packages/dotnet/example/README.md) |

To try sign-in, face verification and document signing locally with synthetic accounts, run the standalone browser playground. [UAE PASS Simulator](testing/uaepass-simulator/README.md)

Flutter and React Native ship the button artwork with their SDKs. The shared artwork guide covers the supported variants, official downloads and how to regenerate each package’s assets. [Button artwork](shared/button-artwork/README.md)

## Face verification

After UAE PASS sign-in, request facial confirmation for a sensitive action using a [dedicated registration](https://docs.uaepass.ae/facial-biometric-transactions-confirmation/steps-to-integrate). The backend compares the returned Emirates ID with the signed-in user's verified ID. UAE PASS enforces the facial challenge. The public sign-in sandbox cannot demonstrate it.

[Flutter](packages/flutter/README.md#face-verification) · [React Native](packages/react-native/README.md#face-verification) · [Node.js](packages/node/README.md#face-verification) · [.NET](packages/dotnet/README.md#face-verification)

## Optional end-to-end staging demo

The Flutter and React Native examples share the staging API for code exchange and sample PDF signing. The Node and ASP.NET Core examples each implement it. [Flutter setup](packages/flutter/example/README.md#optional-backend-exchange) · [React Native setup](packages/react-native/example/README.md#optional-staging-backend) · [Node server](packages/node/example/README.md) · [ASP.NET Core server](packages/dotnet/example/README.md)

## License

[Ali Alkhajeh](https://github.com/Alkhajeh) created and maintains these SDKs under the [MIT License](LICENSE). This independent project is not affiliated with or endorsed by UAE PASS.

If you build on these SDKs, please consider crediting Ali Alkhajeh and linking to the [original repository](https://github.com/Alkhajeh/UAEPass).

UAE PASS trademarks, logos, and official button artwork belong to their respective owners.
