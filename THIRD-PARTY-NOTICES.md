# Third-party notices

RickSSH is MIT-licensed (see [LICENSE](LICENSE)). It ships or builds on the components below; each stays under its own license, available at its link.

## Shipped with the app

| Component | Version | License |
|---|---|---|
| [SSH.NET](https://github.com/sshnet/SSH.NET) | 2026.0.1 | MIT |
| [BouncyCastle.Cryptography](https://github.com/bcgit/bc-csharp) (via SSH.NET) | 2.7.0 | MIT |
| [Microsoft.Extensions.Logging.Abstractions / DependencyInjection.Abstractions](https://github.com/dotnet/runtime) (via SSH.NET) | 8.0 | MIT |
| [System.Security.Cryptography.ProtectedData](https://github.com/dotnet/runtime) | 9.0.0 | MIT |
| [.NET runtime](https://github.com/dotnet/runtime) (self-contained builds) | 9 | MIT |
| [Microsoft.Web.WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2) (Windows) | 1.0.4370.26 | [Microsoft WebView2 SDK license](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4370.26/License) (BSD-style, redistributable) |
| [Photino.NET / Photino.Native](https://github.com/tryphotino/photino.NET) (Linux, macOS) | 4.0 | Apache-2.0 |
| [xterm.js](https://github.com/xtermjs/xterm.js) and addons (fit, image, search, unicode11, web-links, webgl) | 6.0 | MIT |

## Build and test only (not shipped)

TypeScript (Apache-2.0), Vite and Vitest (MIT), xUnit (Apache-2.0), Microsoft.NET.Test.Sdk (MIT). The full npm tree is in `web/package-lock.json`: all MIT, ISC, BSD-3-Clause or Apache-2.0.

## Runtime requirements (not bundled)

Microsoft Edge WebView2 Runtime (part of Windows 11), WebKitGTK (LGPL-2.1, Linux system package), WKWebView (macOS).
