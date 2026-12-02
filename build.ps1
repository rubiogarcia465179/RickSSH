# Build RickSSH natively on Windows (PowerShell, .NET 9 SDK, Node 20+).
#   ./build.ps1                      -> web UI + build + tests
#   ./build.ps1 -Publish             -> self-contained RickSSH.exe in ./publish/<rid>
#   ./build.ps1 -Publish -Runtime win-x64
param([switch]$Publish, [string]$Runtime = $(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }))
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    Push-Location web
    if (-not (Test-Path node_modules)) { npm ci --no-audit --no-fund }
    npm run build
    Pop-Location
    if ($Publish) {
        dotnet publish src/RickSSH.App/RickSSH.App.csproj -c Release -r $Runtime -p:SkipWebBuild=true -o "publish/$Runtime"
        Write-Host "Built publish/$Runtime/RickSSH.exe"
    } else {
        dotnet build RickSSH.sln -c Release -p:SkipWebBuild=true
        dotnet test tests/RickSSH.Core.Tests -c Release --no-build
        dotnet test tests/RickSSH.Host.Tests -c Release --no-build
        Push-Location web; npm test; Pop-Location
    }
} finally { Pop-Location }
