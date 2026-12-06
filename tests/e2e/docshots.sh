#!/bin/bash
# Regenerates docs/screenshots from the real app (WSL + Windows build, like run-e2e.sh):
#   scripts/test-sshd.sh && ./build.sh publish && tests/e2e/docshots.sh
# Each phase gets a fresh app with the fixture sessions. Your user name and the test folder are redacted (see docshots.mjs).
set -u
TESTDIR="${RICKSSH_TEST_DIR:-$(pwd)/.test-sshd}"; REPO=$(pwd)
WINTEMP="$(cd /mnt/c && cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"; B="$(wslpath -u "$WINTEMP")/rickssh-build"; W=$(wslpath -w $B)
PS=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe; OUT=$B/out-win-arm64; SHOTS=$B/docshots-new
mkdir -p $SHOTS; cp "$REPO/tests/e2e/docshots.mjs" $B/
# The fixture's non-loopback host is this machine's WSL address: redacted too.
SHOT_IP=$(python3 -c "import json,sys; print(next((s['host'] for s in json.load(open(sys.argv[1]))['sessions'] if s['host'] != '127.0.0.1'), ''))" $B/fixture-sessions.json)
export RICKSSH_SHOT_USER="$(whoami)" RICKSSH_SHOT_DIR="$TESTDIR" RICKSSH_SHOT_IP="$SHOT_IP"; export WSLENV="RICKSSH_SHOT_USER:RICKSSH_SHOT_DIR:RICKSSH_SHOT_IP${WSLENV:+:$WSLENV}"
for phase in ${@:-split trust panel themes termthemes}; do
  /mnt/c/Windows/System32/taskkill.exe /IM RickSSH.exe /T /F >/dev/null 2>&1; sleep 1
  # Fixture sessions, filed like a real setup: api-01 in Production, db-01 in Staging.
  python3 -c "import json,sys; d=json.load(open(sys.argv[1])); [s.update(folderId={'api1':'fprod','db1':'fstage'}[s['id']]) for s in d['sessions'] if s['id'] in ('api1','db1')]; json.dump(d, open(sys.argv[2],'w'))" $B/fixture-sessions.json $OUT/data/sessions.json
  rm -f $OUT/data/settings.json
  [ "$phase" = trust ] && rm -f $OUT/data/known_hosts.json   # show the first-connection dialog
  (cd /mnt/c && $PS -NoProfile -Command "\$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9333'; Start-Process -FilePath '$W\\out-win-arm64\\RickSSH.exe'" >/dev/null)
  (cd /mnt/c && timeout 180 "/mnt/c/Program Files/nodejs/node.exe" "$W\\docshots.mjs" $phase "$W\\docshots-new" 2>&1 | tr -d '\r')
done
/mnt/c/Windows/System32/taskkill.exe /IM RickSSH.exe /T /F >/dev/null 2>&1
echo "screenshots in $SHOTS — review them, then copy to docs/screenshots"
