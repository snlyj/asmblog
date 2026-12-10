#!/bin/bash
# Forced command for the restricted backup pull key.
set -euo pipefail
if [[ ${SSH_ORIGINAL_COMMAND:-} == status ]]; then
    exec cat -- /var/lib/asmblog-security-watch/status.json
fi
cmd=${SSH_ORIGINAL_COMMAND:-}
case "$cmd" in
    security-list|security-get\ *)
        cd /var/lib/asmblog-ban-backup
        cmd=${cmd#security-}
        ;;
    *) cd /home/ubuntu/backups ;;
esac
exec 9<.backup.lock
flock -s 9
if [[ $cmd == list ]]; then
    shopt -s nullglob
    for entry in asmblog-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].tar.gz.cms; do
        # Compute the digest from the published file. A host crash between the
        # two publication renames can leave a stale or missing checksum sidecar.
        read -r digest _ < <(sha256sum -- "$entry")
        printf '%s %s %s\n' "${entry:8:8}" "$digest" "$(stat -c %s -- "$entry")"
    done
elif [[ $cmd =~ ^get\ ([0-9]{8})$ ]]; then
    exec cat -- "asmblog-${BASH_REMATCH[1]}.tar.gz.cms"
else
    exit 2
fi
