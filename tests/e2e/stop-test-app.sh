#!/bin/bash
# Stops only the RickSSH started from the test build (%TEMP%\rickssh-build\out-win-arm64), with its WebView2
# processes. Your own RickSSH, and the sessions open in it, are left alone.
PS=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
(cd /mnt/c && $PS -NoProfile -Command "Get-Process RickSSH -ErrorAction SilentlyContinue | Where-Object { \$_.Path -like (Join-Path \$env:TEMP 'rickssh-build\out-win-arm64\*') } | ForEach-Object { taskkill.exe /PID \$_.Id /T /F | Out-Null }" >/dev/null 2>&1)
true
