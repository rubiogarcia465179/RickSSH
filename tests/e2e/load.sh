#!/bin/bash
# Memory and idle CPU of the published app with many terminals (WSL + Windows build, like run-e2e.sh):
#   scripts/test-sshd.sh && ./build.sh publish && tests/e2e/load.sh [terminals]
set -u
WINTEMP="$(cd /mnt/c && cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"; B="$(wslpath -u "$WINTEMP")/rickssh-build"; W=$(wslpath -w $B)
OUT=$B/out-win-arm64; cp "$(pwd)/tests/e2e/load.mjs" $B/
cp $B/fixture-sessions.json $OUT/data/sessions.json; rm -f $OUT/data/settings.json
(cd /mnt/c && timeout 400 "/mnt/c/Program Files/nodejs/node.exe" "$W\\load.mjs" "$W\\out-win-arm64\\RickSSH.exe" "${1:-12}" 2>&1 | tr -d '\r')
