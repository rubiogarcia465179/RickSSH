#!/bin/bash
# One E2E iteration (from WSL, Windows build): ./tests/e2e/run-e2e.sh <n>. Needs scripts/test-sshd.sh running,
# a published build (./build.sh publish) in %TEMP%\rickssh-build\out-win-arm64 with portable.flag and demo sessions,
# and rickssh-e2e.mjs copied next to it. Your clipboard is saved and restored around the run.
# One test iteration: clean state, launch app (separately from clipboard setup), drive it, clean up.
TESTDIR="${RICKSSH_TEST_DIR:-$(pwd)/.test-sshd}"  # resolved before the cd below
STOP="$(cd "$(dirname "$0")" && pwd)/stop-test-app.sh"
WINTEMP="$(cd /mnt/c && cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"; B="$(wslpath -u "$WINTEMP")/rickssh-build"; W=$(wslpath -w $B); PS=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe; OUT=$B/out-win-arm64; N=$1
"$STOP"
[ -f $B/fixture-sessions.json ] && cp $B/fixture-sessions.json $OUT/data/sessions.json  # same sessions/folders every run
rm -f $OUT/data/settings.json; mkdir -p $B/iter-$N; rm -f $B/iter-$N/done $B/iter-$N/kill.flag  # a reused iteration folder must not stop the watcher
cd /mnt/c
$PS -NoProfile -Command "\$t = Get-Clipboard -Raw; if (\$t) { Set-Content -LiteralPath '$W\\clip-backup.txt' -Value \$t -NoNewline } else { Remove-Item -ErrorAction SilentlyContinue '$W\\clip-backup.txt' }; Set-Clipboard -Path '$W\\pasted-file.txt'" >/dev/null
$PS -NoProfile -Command "\$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9333 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion'; Start-Process -FilePath '$W\\out-win-arm64\\RickSSH.exe'" >/dev/null
( while [ ! -f $B/iter-$N/done ]; do if [ -f $B/iter-$N/kill.flag ]; then pkill -P $(cat $TESTDIR/sshd-demo.pid); rm -f $B/iter-$N/kill.flag; fi; sleep 0.05; done ) & WATCH=$!
timeout 420 "/mnt/c/Program Files/nodejs/node.exe" "$W\\rickssh-e2e.mjs" "$W\\dropped-file.txt" "$W\\iter-$N" 2>&1 | tr -d '\r' | cat; CODE=${PIPESTATUS[0]}
[ "$CODE" = 3 ] && $PS -NoProfile -ExecutionPolicy Bypass -File "$W\\error-box.ps1" | tr -d '\r'
touch $B/iter-$N/done; wait $WATCH 2>/dev/null
"$STOP"
$PS -NoProfile -Command "if (Test-Path '$W\\clip-backup.txt') { Set-Clipboard -Value (Get-Content -LiteralPath '$W\\clip-backup.txt' -Raw) } else { Set-Clipboard -Value ' ' }" >/dev/null
exit $CODE
