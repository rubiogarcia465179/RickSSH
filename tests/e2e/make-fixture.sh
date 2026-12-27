#!/bin/bash
# Prepares the published test build for the E2E scripts: portable mode, the demo sessions they expect
# (all on the servers of scripts/test-sshd.sh, through two addresses so there are two groups) and the files they use.
set -euo pipefail
cd "$(dirname "$0")/../.."
KEYS="${RICKSSH_TEST_DIR:-$(pwd)/.test-sshd}"
WINTEMP="$(cd /mnt/c && /mnt/c/Windows/System32/cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"
B="$(wslpath -u "$WINTEMP")/rickssh-build"; OUT="$B/out-win-arm64"
mkdir -p "$OUT/data"; touch "$OUT/portable.flag"
cp "$KEYS/client_ed25519" "$B/client_ed25519"  # a throwaway key: only the test servers know it
cp tests/e2e/*.mjs tests/e2e/error-box.ps1 "$B/"
echo pasted > "$B/pasted-file.txt"; echo dropped > "$B/dropped-file.txt"
KEY="$(wslpath -w "$B/client_ed25519")" OTHER="$(hostname -I | cut -d' ' -f1)" python3 - "$B/fixture-sessions.json" <<'PY'
import json, os, sys
def s(id, name, host, port, folder=None, space='swork', **more):
    return dict(id=id, name=name, host=host, port=port, username=os.environ['USER'], folderId=folder, spaceId=space, privateKeyPath=os.environ['KEY'], **more)
here, other = '127.0.0.1', os.environ['OTHER']
json.dump(dict(version=2,
  spaces=[dict(id='swork', name='Work'), dict(id='shome', name='Home'), dict(id='slocal', name='Local'), dict(id='svpn', name='VPN')],
  folders=[dict(id='fprod', name='Production', spaceId='swork'), dict(id='fstage', name='Staging', spaceId='swork')],
  sessions=[s('web1', 'web-01', here, 2223, 'fprod'), s('web2', 'web-02', other, 2223, 'fprod'), s('api1', 'api-01', other, 2223, 'fstage'),
            s('db1', 'db-01', here, 2223, 'fstage'), s('mac', 'mac', here, 2224, None, 'shome'), s('pi', 'pi-hole', here, 2223, None, 'shome')]), open(sys.argv[1], 'w'), indent=1)
PY
cp "$B/fixture-sessions.json" "$OUT/data/sessions.json"
echo "fixture ready in $OUT"
