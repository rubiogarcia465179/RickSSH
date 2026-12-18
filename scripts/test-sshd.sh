#!/bin/bash
# Starts two throwaway OpenSSH servers as the current user (no root, no system changes):
#   :2222  normal shell (your own ~/.bashrc)
#   :2223  demo shell: neutral prompt "admin@web-01" and a small demo home (used for screenshots/E2E)
#   :2224  same demo home with a colourless prompt, like macOS zsh or root on Ubuntu (prompt colouring E2E)
#   :2225  same demo home with SFTP switched off, like a Junos router (files panel over shell commands)
# Everything lives in $RICKSSH_TEST_DIR (default: ./.test-sshd). Stop with: kill $(cat .test-sshd/*.pid)
set -euo pipefail
S="${RICKSSH_TEST_DIR:-$(pwd)/.test-sshd}"
mkdir -p "$S/demo-home"/{projects/api,projects/web,logs,backups}
[ -f "$S/host_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -f "$S/host_ed25519"
[ -f "$S/client_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -C rickssh-test -f "$S/client_ed25519"
cp "$S/client_ed25519.pub" "$S/authorized_keys"; chmod 600 "$S/authorized_keys"
printf 'server {\n  listen 80;\n}\n' > "$S/demo-home/projects/web/nginx.conf"
echo '{"name":"api"}' > "$S/demo-home/projects/api/package.json"
seq 1 200 | sed 's/^/2026-12-02 INFO request /' > "$S/demo-home/logs/app.log"
head -c 300000 /dev/urandom > "$S/demo-home/backups/db-2026-12-01.sql.gz"
echo "# Demo server" > "$S/demo-home/README.md"
cat > "$S/demo.rc" <<RC
PS1='\[\e[1;32m\]admin@web-01\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\\\$ '
HISTCONTROL=ignoreboth
export HOME=$S/demo-home
cd \$HOME
RC
cat > "$S/demo-shell.sh" <<SH
#!/bin/bash
if [ -n "\$SSH_ORIGINAL_COMMAND" ]; then
  case "\$SSH_ORIGINAL_COMMAND" in *sftp*) exec /usr/lib/openssh/sftp-server ;; esac
  exec /bin/bash -c "\$SSH_ORIGINAL_COMMAND"
fi
exec /bin/bash --rcfile $S/demo.rc -i
SH
chmod +x "$S/demo-shell.sh"
cat > "$S/plain.rc" <<RC
PS1='\u@\h \W \\\$ '
HISTCONTROL=ignoreboth
export HOME=$S/demo-home
cd \$HOME
RC
sed "s#demo.rc#plain.rc#" "$S/demo-shell.sh" > "$S/plain-shell.sh"; chmod +x "$S/plain-shell.sh"
common="HostKey $S/host_ed25519
AuthorizedKeysFile $S/authorized_keys
UsePAM no
PasswordAuthentication no
KbdInteractiveAuthentication no
StrictModes no
AllowTcpForwarding yes
LogLevel ERROR"
printf 'Port 2222\nListenAddress 0.0.0.0\nPidFile %s/sshd.pid\nSubsystem sftp internal-sftp\n%s\n' "$S" "$common" > "$S/sshd_config"
printf 'Port 2223\nListenAddress 0.0.0.0\nPidFile %s/sshd-demo.pid\nSubsystem sftp /usr/lib/openssh/sftp-server\nForceCommand %s/demo-shell.sh\n%s\n' "$S" "$S" "$common" > "$S/sshd_demo_config"
/usr/sbin/sshd -f "$S/sshd_config"
printf 'Port 2224\nListenAddress 0.0.0.0\nPidFile %s/sshd-plain.pid\nSubsystem sftp /usr/lib/openssh/sftp-server\nForceCommand %s/plain-shell.sh\n%s\n' "$S" "$S" "$common" > "$S/sshd_plain_config"
/usr/sbin/sshd -f "$S/sshd_demo_config"
/usr/sbin/sshd -f "$S/sshd_plain_config"
# :2225 has no SFTP at all, like a Junos router: the files panel must work over shell commands.
printf 'Port 2225\nListenAddress 0.0.0.0\nPidFile %s/sshd-nosftp.pid\nForceCommand %s/demo-shell.sh\n%s\n' "$S" "$S" "$common" > "$S/sshd_nosftp_config"
/usr/sbin/sshd -f "$S/sshd_nosftp_config"
echo "test servers on :2222, :2223, :2224 and :2225 (no SFTP) — client key: $S/client_ed25519"
