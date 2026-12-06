#!/bin/bash
# Startup and first-connection timings of the published app (WSL + Windows build, like run-e2e.sh):
#   scripts/test-sshd.sh && ./build.sh publish && tests/e2e/perf.sh [runs]
# Prints, in ms from launching RickSSH.exe: window = page starts loading, init = sessions and settings
# loaded, ready = UI on screen; connect = double-click to connected, prompt = to the shell prompt,
# sameServer = a second terminal on the same server.
set -u
WINTEMP="$(cd /mnt/c && cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"; B="$(wslpath -u "$WINTEMP")/rickssh-build"; W=$(wslpath -w $B)
OUT=$B/out-win-arm64; cp "$(pwd)/tests/e2e/perf.mjs" $B/
cp $B/fixture-sessions.json $OUT/data/sessions.json; rm -f $OUT/data/settings.json
(cd /mnt/c && timeout 300 "/mnt/c/Program Files/nodejs/node.exe" "$W\\perf.mjs" "$W\\out-win-arm64\\RickSSH.exe" "${1:-3}" 2>&1 | tr -d '\r')
