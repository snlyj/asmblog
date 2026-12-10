#!/bin/bash
set -euo pipefail
umask 0027
state=/var/lib/asmblog-ban-backup
run=/run/asmblog-ban-backup
cert=/etc/asmblog/backup-recipient.pem
recovery=/etc/asmblog/backup-recovery-recipient.pem
recipient_args=(-recip "$cert" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256)
if [[ -e "$recovery" || -L "$recovery" ]]; then
    recipient_args+=(-recip "$recovery" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256)
fi
exec 9>"$state/.backup.lock"
flock -x 9
scratch=$(mktemp -d "$run/.export.XXXXXXXX")
sealed=$(mktemp "$state/.seal.XXXXXXXX")
digest_tmp=$(mktemp "$state/.digest.XXXXXXXX")
trap 'rm -f -- "$scratch/permanent-bans.jsonl" "$sealed" "$digest_tmp"; rmdir -- "$scratch"' EXIT
/usr/bin/python3 -I -B /usr/local/lib/asmblog-health/ban_recovery.py export > "$scratch/permanent-bans.jsonl"
day=$(date -u +%Y%m%d)
final="$state/asmblog-$day.tar.gz.cms"
# The private change marker also tracks recipients, so adding a recovery key reseals.
{ cat -- "$scratch/permanent-bans.jsonl" "$cert"; if [[ -e "$recovery" || -L "$recovery" ]]; then cat -- "$recovery"; fi; } | sha256sum | cut -d' ' -f1 > "$digest_tmp"
if [[ -s "$final" && -f "$state/.last-state" ]] && cmp -s "$digest_tmp" "$state/.last-state"; then
    touch "$state/.last-success"
    exit 0
fi
tar -czf - -C "$scratch" permanent-bans.jsonl |
    openssl cms -encrypt -binary -stream -outform DER -aes-256-gcm "${recipient_args[@]}" -out "$sealed"
openssl cms -inform DER -in "$sealed" -cmsout -noout
chmod 0640 "$sealed" # Only ciphertext is readable by the restricted SSH observer.
sync "$sealed" "$digest_tmp"
mv -fT -- "$sealed" "$final"
mv -fT -- "$digest_tmp" "$state/.last-state"
touch "$state/.last-success"
sync "$state"
shopt -s nullglob
archives=("$state"/asmblog-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].tar.gz.cms)
for ((i=0; i<${#archives[@]}-7; i++)); do rm -f -- "${archives[i]}"; done
