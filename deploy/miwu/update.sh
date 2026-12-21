#!/usr/bin/env bash
set -euo pipefail
umask 022
COMMIT='@short@'
FULL='@full@'
SHA='@sha@'
ROOT=/opt/miwu
RELEASE="$ROOT/releases/$COMMIT"
NODE=/opt/three-kingdoms-chess/runtime/node-v24.22.1-linux-x64/bin/node
UNIT=/etc/systemd/system/miwu.service
SNIPPET=/etc/nginx/snippets/miwu.conf
fail() { echo "miwu: $*" >&2; exit 1; }
[[ $EUID == 0 && -x "$NODE" ]] || fail "Requires root and $NODE"
nginx -t
systemctl is-active --quiet nginx || fail 'Nginx is not active'
install -d -m 755 "$ROOT/releases"
exec 9>"$ROOT/.update.lock"
flock -n 9 || fail 'Another miwu deployment is active'
for file in "$UNIT" "$SNIPPET"; do
  if [[ -e "$file" || -L "$file" ]]; then
    [[ -f "$file" && ! -L "$file" ]] && grep -qxF '# Managed by package-miwu' "$file" \
      || fail "Unmanaged file: $file"
  fi
done

prev=''
active=0
enabled=0
if [[ -L "$ROOT/current" ]]; then
  prev=$(readlink -f "$ROOT/current")
  [[ "$prev" == "$ROOT"/releases/* && -s "$prev/RELEASE_COMMIT" ]] || fail 'Invalid current link'
elif [[ -e "$ROOT/current" ]]; then
  fail 'Current is not a symlink'
fi
systemctl is-active --quiet miwu.service && active=1
systemctl is-enabled --quiet miwu.service 2>/dev/null && enabled=1
if [[ ! -f "$UNIT" ]]; then
  [[ "$(systemctl show -p LoadState --value miwu.service)" == not-found ]] || fail 'Existing miwu unit'
fi
if (( ! active )); then
  python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 3017))' || fail 'Port 3017 in use'
fi

install -d -m 700 /var/backups/miwu
backup=$(mktemp -d "/var/backups/miwu/$COMMIT.XXXXXXXX")
echo "Backup: $backup"
printf '%s\n' "$prev" > "$backup/previous"
cp "/tmp/miwu-$COMMIT.tar" "$backup/package.tar"
echo "$SHA  $backup/package.tar" | sha256sum -c -
if [[ -e "$RELEASE" || -L "$RELEASE" ]]; then
  [[ ! -L "$RELEASE" && "$(cat "$RELEASE/ARCHIVE_SHA256")" == "$SHA" ]] || fail 'Release already exists with different content'
else
  stage=$(mktemp -d "$ROOT/releases/.stage-$COMMIT.XXXXXXXX")
  tar --no-same-owner -xf "$backup/package.tar" -C "$stage"
  echo "$SHA" > "$stage/ARCHIVE_SHA256"
  chmod 755 "$stage"
  mv -T "$stage" "$RELEASE"
fi
cd "$RELEASE"
[[ "$(cat RELEASE_COMMIT)" == "$FULL" && -s client/index.html ]] || fail 'Invalid release'
"$NODE" --check server.cjs
mkdir "$backup/new" "$backup/old"
python3 deploy/configure-nginx.py "$backup/new"
install -Dm644 deploy/miwu.conf "$backup/new$SNIPPET"
install -Dm644 deploy/miwu.service "$backup/new$UNIT"

switch_to() {
  local link="$ROOT/.next-$$"
  ln -s "$1" "$link" && mv -Tf "$link" "$ROOT/current"
}
changed=()
restarted=0
reloaded=0
switched=0
rollback() {
  local rc=$?
  trap - EXIT
  set +e
  echo "Activation failed. Restoring from $backup" >&2
  if (( ! enabled && restarted )); then systemctl disable miwu.service; fi
  if (( ! active && restarted )); then systemctl stop miwu.service; fi
  for file in "${changed[@]}"; do
    if [[ -f "$backup/old$file" ]]; then
      cp -p "$backup/old$file" "$file"
    elif [[ -f "$file" ]]; then
      unlink "$file"
    fi
  done
  if (( switched )); then
    if [[ -n "$prev" ]]; then switch_to "$prev"; else unlink "$ROOT/current"; fi
  fi
  systemctl daemon-reload
  if (( active && restarted )); then systemctl restart miwu.service; fi
  if (( reloaded )); then nginx -t && systemctl reload nginx; fi
  exit "$rc"
}
trap rollback EXIT
trap 'exit 1' HUP INT TERM
while IFS= read -r -d '' src; do
  file=${src#"$backup/new"}
  if cmp -s "$file" "$src"; then continue; fi
  if [[ -f "$file" ]]; then
    cp -p --parents "$file" "$backup/old/"
    chmod --reference="$file" "$src"
    chown --reference="$file" "$src"
  fi
  changed+=("$file")
  cp -p "$src" "$file"
done < <(find "$backup/new" -type f -print0)
nginx -t

if [[ "$prev" != "$RELEASE" ]]; then
  switch_to "$RELEASE"
  switched=1
fi
if (( switched || ! active )) || [[ -f "$backup/old$UNIT" ]]; then
  systemctl daemon-reload
  restarted=1
  systemctl restart miwu.service
fi

get() { curl --noproxy '*' --silent --show-error --fail --max-time 5 "$@"; }
probe() {
  local base=$1
  shift
  get "$@" "$base/health" | grep -E '"ok"[[:space:]]*:[[:space:]]*true' >/dev/null || return 1
  get "$@" "$base/" | cmp -s - client/index.html || return 1
  get "$@" "$base/@asset@" | cmp -s - client/@asset@ || return 1
  get "$@" "$base/socket.io/?EIO=4&transport=polling" | grep -F '0{"sid":' >/dev/null || return 1
}
ready=0
for i in {1..12}; do
  sleep 1
  if systemctl is-active --quiet miwu.service && probe 'http://127.0.0.1:3017/miwu'; then
    ready=1
    break
  fi
done
(( ready )) || fail 'Local health check failed, see journalctl -u miwu'
if (( ${#changed[@]} )); then
  reloaded=1
  systemctl reload nginx
  sleep 1
fi
verified=0
while IFS= read -r host; do
  if probe "https://$host/miwu" --connect-to "$host:443:127.0.0.1:443" -H "Origin: https://$host"; then
    echo "MIWU_URL=https://$host/miwu/"
    verified=1
  else
    echo "Warning: failed local HTTPS check for $host. Verify its certificate and nginx route." >&2
  fi
done < "$backup/hosts"
(( verified )) || fail 'No working HTTPS route'
if (( ! enabled )); then systemctl enable miwu.service; fi
trap - EXIT HUP INT TERM
echo "DEPLOYED_COMMIT=$COMMIT"
