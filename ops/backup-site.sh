#!/bin/bash
set -euo pipefail
umask 077

site=/home/ubuntu/asmblog/site
backups=/home/ubuntu/backups
recipient=/etc/asmblog/backup-recipient.pem
recovery=/etc/asmblog/backup-recovery-recipient.pem
recipient_args=(-recip "$recipient" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256)
if [[ -e "$recovery" || -L "$recovery" ]]; then
    recipient_args+=(-recip "$recovery" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256)
fi
install -d -m 0700 "$backups"
exec 9>"$backups/.backup.lock"
flock -x 9
work=$(mktemp -d "$backups/.stage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
name=asmblog-$(date -u +%Y%m%d).tar.gz.cms

# Check the source tree before and after streaming. Directory metadata catches
# entries added or removed during a run; inode and ctime catch atomic replaces.
source_state() (
    cd "$site" || exit 1
    python3 - <<'PY'
import hashlib
import os
import stat

digest = hashlib.sha256()
required = {"config.ini": stat.S_IFREG, "content": stat.S_IFDIR, "content/posts": stat.S_IFDIR}

def visit(path):
    entry = os.lstat(path)
    kind = stat.S_IFMT(entry.st_mode)
    if kind not in (stat.S_IFREG, stat.S_IFDIR) or kind != required.pop(path, kind):
        raise SystemExit("Unexpected backup source type")
    if kind == stat.S_IFREG and entry.st_nlink != 1:
        raise SystemExit("Unexpected hard-linked backup source")
    fields = (entry.st_dev, entry.st_ino, entry.st_mode, entry.st_size,
              entry.st_mtime_ns, entry.st_ctime_ns)
    digest.update(os.fsencode(path) + b"\0" + repr(fields).encode("ascii") + b"\0")
    if kind == stat.S_IFDIR:
        for child in sorted(os.listdir(path)):
            visit(path + "/" + child)

try:
    visit("config.ini")
    visit("content")
except FileNotFoundError:
    raise SystemExit(75)  # An entry vanished while scanning.
if required:
    raise SystemExit("Backup is missing required site data")
print(digest.hexdigest())
PY
)

# Validate the actual tar members as the bytes pass to gzip. With pipefail, a
# source read, validation, compression, or encryption error prevents publication.
validate_tar() {
    python3 -c '
from pathlib import PurePosixPath
import sys
import tarfile

class Forward:
    def read(self, size):
        data = sys.stdin.buffer.read(size)
        sys.stdout.buffer.write(data)
        return data

stream = Forward()
required = {"config.ini": tarfile.REGTYPE, "content": tarfile.DIRTYPE, "content/posts": tarfile.DIRTYPE}
with tarfile.open(fileobj=stream, mode="r|") as archive:
    for member in archive:
        path = PurePosixPath(member.name)
        if (not path.parts or path.is_absolute() or ".." in path.parts
                or (path != PurePosixPath("config.ini") and path.parts[0] != "content")
                or member.type not in (tarfile.REGTYPE, tarfile.DIRTYPE)
                or member.type != required.pop(member.name, member.type)):
            raise SystemExit("Unexpected backup member type or path")
if required:
    raise SystemExit("Backup is missing required site data")
while stream.read(65536):
    pass
'
}

make_snapshot() {
    local before after stream_status=0
    before=$(source_state) || return "$?"
    tar -cf - -C "$site" -- config.ini content | validate_tar | gzip -c |
        openssl cms -encrypt -binary -stream -outform DER -aes-256-gcm \
            "${recipient_args[@]}" \
            -out "$work/$name" || stream_status=$?
    after=$(source_state) || return "$?"
    if [[ "$before" != "$after" ]]; then
        return 75
    fi
    return "$stream_status"
}

for attempt in 1 2 3; do
    if make_snapshot; then
        break
    else
        status=$?
    fi
    if ((status != 75)); then exit "$status"; fi
    if ((attempt == 3)); then
        echo "Site data kept changing; keeping the previous snapshot." >&2
        exit 75
    fi
    echo "Site data changed during backup; retrying." >&2
    sleep "$attempt"
done
(cd "$work" && sha256sum "$name" > "$name.sha256")
sync "$work/$name" "$work/$name.sha256"
mv -fT -- "$work/$name" "$backups/$name"
mv -fT -- "$work/$name.sha256" "$backups/$name.sha256"
sync "$backups"

# Expose only the most recent ciphertext in deployments using the Studio mount.
download=/var/lib/asmblog-encrypted-export
if [[ -d "$download" ]]; then
    (
        published=$(mktemp "$download/.latest.XXXXXXXX")
        trap 'rm -f -- "$published"' EXIT
        cat -- "$backups/$name" > "$published"
        chmod 0640 "$published"
        sync "$published"
        mv -fT -- "$published" "$download/latest.tar.gz.cms"
        sync "$download"
    )
fi

# The date-based filenames sort chronologically. Keep the seven newest snapshots.
shopt -s nullglob
archives=("$backups"/asmblog-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].tar.gz.cms)
for ((i=0; i<${#archives[@]}-7; i++)); do
    rm -f -- "${archives[i]}" "${archives[i]}.sha256"
done
