#!/usr/bin/env bash
# Opt-in integration fixture: temporary, unprivileged SSH on IPv4 loopback only.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${PI_ENV_TEST_BIN:?Set PI_ENV_TEST_BIN to pi-env}"
[[ $EUID != 0 && -x $PI_ENV_TEST_BIN && $PI_ENV_TEST_BIN =~ ^/[a-zA-Z0-9._/-]+$ ]]
umask 077
tmp=$(mktemp -d "$HOME/.wake-ssh-XXXXXXXX")
pid=
cleanup() { if [[ $pid ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi; rm -rf -- "$tmp"; }
trap cleanup EXIT
for name in server client; do ssh-keygen -q -t ed25519 -N '' -f "$tmp/$name"; done
port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
cat > "$tmp/config" <<CFG
ListenAddress 127.0.0.1
Port $port
HostKey $tmp/server
PidFile $tmp/pid
AuthorizedKeysFile $tmp/client.pub
AllowUsers $(id -un)
AuthenticationMethods publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
DisableForwarding yes
PermitTTY no
PermitUserRC no
ForceCommand $tmp/serve
CFG
cat > "$tmp/serve" <<'RUN'
#!/usr/bin/env bash
set -eu
[[ $SSH_ORIGINAL_COMMAND =~ ^serve\ --token\ ([a-f0-9]+)$ ]] || exit 1
RUN
printf 'exec %q serve --token "${BASH_REMATCH[1]}"\n' "$PI_ENV_TEST_BIN" >> "$tmp/serve"
chmod 700 "$tmp/serve"
awk -v port="$port" '{print "[127.0.0.1]:"port,$1,$2}' "$tmp/server.pub" > "$tmp/known"
/usr/bin/sshd -D -e -f "$tmp/config" 2>"$tmp/log" & pid=$!
for _ in {1..50}; do [[ -s $tmp/pid ]] && break; sleep .05; done
kill -0 "$pid" || { head -2 "$tmp/log"; exit 1; }
cat > "$tmp/transport" <<RUN
#!/usr/bin/env bash
exec ssh -F /dev/null -o BatchMode=yes -o IdentityAgent=none -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$tmp/known -T -p $port -i $tmp/client 127.0.0.1 "\$@"
RUN
chmod 700 "$tmp/transport"
PI_ENV_TEST_BIN="$tmp/transport" node --test test/native.test.ts
