#!/bin/bash
# Build RickSSH from WSL with the Windows .NET SDK (and Windows Node for the web UI).
#   ./build.sh                  -> web UI + build + all tests
#   ./build.sh publish [rid]    -> self-contained RickSSH.exe (default: this PC's architecture)
#   ./build.sh install          -> publish, copy to %USERPROFILE%\RickSSH, desktop shortcut
# Sources are copied to %TEMP% first: building on the Windows side of the filesystem is much
# faster, and keeps Linux and Windows obj/ folders apart.
set -euo pipefail
cd "$(dirname "$0")"
MODE="${1:-build}"
DOTNET="/mnt/c/Program Files/dotnet/dotnet.exe"
WINTEMP="$(cd /mnt/c && /mnt/c/Windows/System32/cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"
WORK="$(wslpath -u "$WINTEMP")/rickssh-build"
ARCH="$(cd /mnt/c && /mnt/c/Windows/System32/cmd.exe /c 'echo %PROCESSOR_ARCHITECTURE%' 2>/dev/null | tr -d '\r')"
RID=win-x64; [ "$ARCH" = "ARM64" ] && RID=win-arm64
[ -n "${2:-}" ] && RID="$2"

mkdir -p "$WORK/source"
rm -rf "$WORK/source/src" "$WORK/source/tests" "$WORK/source/tools" "$WORK/source/web/src"
tar --exclude=bin --exclude=obj --exclude=node_modules --exclude=wwwroot -cf - \
  Directory.Build.props global.json RickSSH.sln src tests tools web | tar -xf - -C "$WORK/source"
W="$(wslpath -w "$WORK/source")"

echo "== web UI"
# The kept node_modules is only good for the package list it was installed from.
LOCK="$WORK/source/web/node_modules/.rickssh-lock"
if ! cmp -s web/package-lock.json "$LOCK"; then
  (cd "$WORK/source/web" && /mnt/c/Windows/System32/cmd.exe /c "cd /d $W\\web && npm ci --no-audit --no-fund" 2>&1 | tr -d '\r' | tail -3)
  cp web/package-lock.json "$LOCK"
fi
(cd "$WORK/source/web" && /mnt/c/Windows/System32/cmd.exe /c "cd /d $W\\web && npm run build" 2>&1 | tr -d '\r' | tail -5)

run() { (cd /mnt/c && "$DOTNET" "$@" --nologo 2>&1) | tr -d '\r' | grep -E "error|warn|Passed!|Failed!|Build succeeded|->" | sed 's/ \[[A-Z]:.*//' | sort -u | head -60; }

if [ "$MODE" = "publish" ] || [ "$MODE" = "install" ]; then
  echo "== publish ($RID)"
  # Start clean (files of an older build would otherwise be installed too); keep test data.
  [ -d "$WORK/out-$RID" ] && find "$WORK/out-$RID" -mindepth 1 -maxdepth 1 ! -name data ! -name portable.flag -exec rm -rf {} +
  run publish "$W\\src\\RickSSH.App\\RickSSH.App.csproj" -c Release -r "$RID" -p:SkipWebBuild=true -o "$W\\..\\out-$RID"
  test -f "$WORK/out-$RID/RickSSH.exe" && echo "BUILT $(wslpath -w "$WORK/out-$RID/RickSSH.exe")"
else
  echo "== build + test"
  run build "$W\\RickSSH.sln" -c Release -p:SkipWebBuild=true
  run test "$W\\tests\\RickSSH.Core.Tests\\RickSSH.Core.Tests.csproj" -c Release --no-build &
  run test "$W\\tests\\RickSSH.Host.Tests\\RickSSH.Host.Tests.csproj" -c Release --no-build &
  wait
fi

if [ "$MODE" = "install" ]; then
  echo "== install"
  PS=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
  OUTW="$(wslpath -w "$WORK/out-$RID")"
  (cd /mnt/c && $PS -NoProfile -Command "Get-Process RickSSH -ErrorAction SilentlyContinue | Stop-Process; \$dest = Join-Path \$env:USERPROFILE 'RickSSH'; robocopy '$OUTW' \$dest /MIR /XD data /XF portable.flag /NFL /NDL /NJH /NJS /NP | Out-Null; \$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'RickSSH.lnk')); \$s.TargetPath = (Join-Path \$dest 'RickSSH.exe'); \$s.WorkingDirectory = \$dest; \$s.Save(); 'installed to ' + \$dest" | tr -d '\r')
fi
