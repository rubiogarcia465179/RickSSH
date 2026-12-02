# Contributing

Thanks for helping. A few rules keep RickSSH fast and safe.

## Build and test

```bash
cd web && npm ci && npm test && npm run build && cd ..
dotnet build RickSSH.sln -c Release -p:SkipWebBuild=true
dotnet test tests/RickSSH.Core.Tests -c Release
dotnet test tests/RickSSH.Host.Tests -c Release
```

From WSL with the Windows SDK: `./build.sh`. End-to-end: [docs/TESTING.md](docs/TESTING.md).

## Principles

1. **Hot paths stay simple.** Input, output and flow control are described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#5-the-path-of-a-keystroke). Changes there need numbers before and after (benchmark or E2E).
2. **No custom crypto.** Use SSH.NET and .NET primitives. Security-relevant changes update [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).
3. **Nothing outside RickSSH's own folders** is modified on the user's computer, and nothing is installed or written on servers unless the user explicitly asks (e.g. *Install public key*).
4. **Secrets never go into `sessions.json`, logs, or exceptions.**
5. **Measure, don't guess.** Claims about speed go into [docs/PERFORMANCE.md](docs/PERFORMANCE.md) with how they were measured.

## Style

C#: file-scoped namespaces, nullable enabled, `.editorconfig`. TypeScript: strict mode, no framework, small modules. Comments explain *why*.
