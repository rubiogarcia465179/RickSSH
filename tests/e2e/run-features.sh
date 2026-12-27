#!/bin/bash
# The newer features in the real app (Windows build, from WSL): ./tests/e2e/run-features.sh
# Needs scripts/test-sshd.sh running and ./build.sh publish. Uses its own ssh-agent with throwaway keys, and
# doesn't touch the clipboard.
cd "$(dirname "$0")/../.."
T="${RICKSSH_TEST_DIR:-$(pwd)/.test-sshd}"; STOP="$(pwd)/tests/e2e/stop-test-app.sh"
"$STOP"; tests/e2e/make-fixture.sh >/dev/null || exit 1
WINTEMP="$(cd /mnt/c && /mnt/c/Windows/System32/cmd.exe /c 'echo %TEMP%' 2>/dev/null | tr -d '\r')"; B="$(wslpath -u "$WINTEMP")/rickssh-build"; W="$(wslpath -w "$B")"
OUT="$B/out-win-arm64"; R="$B/features"; rm -rf "$R"; mkdir -p "$R/sync"; rm -f "$OUT/data/settings.json"
tmux -L rickssh kill-session -t '=rk-keep-1' 2>/dev/null  # a run that was cut short leaves it running, as it should
[ -f "$T/client_rsa" ] || ssh-keygen -q -t rsa -b 3072 -N '' -C e2e-rsa -f "$T/client_rsa"
cat "$T/client_ed25519.pub" "$T/client_rsa.pub" > "$T/authorized_keys"
eval "$(ssh-agent)" >/dev/null; ssh-add -q "$T/client_ed25519" "$T/client_rsa"
python3 - "$OUT/data/sessions.json" "$T" <<'PY'
import copy, json, subprocess, sys
path, t = sys.argv[1:]
d = json.load(open(path)); base = d['sessions'][0]
fp = lambda k: subprocess.check_output(['ssh-keygen', '-lf', f'{t}/{k}.pub'], text=True).split()[1]
def add(id, **more): d['sessions'].append({**copy.deepcopy(base), 'id': id, 'name': id, **more})
add('keep', advanced=dict(persistent=True))
for id, key in (('agent-ed', fp('client_ed25519')), ('agent-rsa', fp('client_rsa')), ('agent-gone', 'SHA256:none')):
    add(id, auth='Agent', agentKey=key, privateKeyPath=None)
json.dump(d, open(path, 'w'))
PY
PORT=9444; PIPE=rickssh-e2e-agent; NODE="/mnt/c/Program Files/nodejs/node.exe"
python3 - "$SSH_AUTH_SOCK" $PORT <<'PY' &
import socket, sys, threading
srv = socket.create_server(('127.0.0.1', int(sys.argv[2])))
def pump(a, b):
    try:
        while (x := a.recv(65536)): b.sendall(x)
    except OSError: pass
    for s in (a, b):
        try: s.shutdown(socket.SHUT_RDWR)
        except OSError: pass
while True:
    c, _ = srv.accept(); u = socket.socket(socket.AF_UNIX); u.connect(sys.argv[1])
    for p in ((c, u), (u, c)): threading.Thread(target=pump, args=p, daemon=True).start()
PY
BRIDGE=$!
(cd /mnt/c; exec "$NODE" "$W\\agent-pipe.mjs" $PIPE $PORT) & PIPEJS=$!
( while [ ! -f "$R/done" ]; do if [ -f "$R/kill.flag" ]; then rm -f "$R/kill.flag"; pkill -P "$(cat "$T/sshd-demo.pid")"; fi; sleep 0.1; done ) & WATCH=$!
PS=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
(cd /mnt/c; $PS -NoProfile -Command "\$env:SSH_AUTH_SOCK='\\\\.\\pipe\\$PIPE'; \$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9333 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-features=CalculateNativeWinOcclusion'; Start-Process -FilePath '$W\\out-win-arm64\\RickSSH.exe'" >/dev/null
timeout 180 "$NODE" "$W\\features.mjs" "$W\\features\\sync" "$W\\features" 2>&1 | tr -d '\r'; CODE=${PIPESTATUS[0]}
[ "$CODE" = 3 ] && $PS -NoProfile -ExecutionPolicy Bypass -File "$W\\error-box.ps1" | tr -d '\r'; exit $CODE); CODE=$?
touch "$R/done"; kill $BRIDGE $PIPEJS 2>/dev/null; wait $WATCH 2>/dev/null; ssh-agent -k >/dev/null; "$STOP"
exit $CODE
