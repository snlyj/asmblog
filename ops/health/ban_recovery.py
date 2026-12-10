"""Export permanent ban state or restore it to a new, offline directory."""
import argparse
from contextlib import closing
import ipaddress
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile

VISITORS = Path("/var/lib/asmblog-visitors/visitors.sqlite3")
FAIL2BAN = Path("/var/lib/fail2ban/fail2ban.sqlite3")
REASONS = {"reader", "studio", "migrated"}
MAGIC = "asmblog-permanent-bans-v1"


def address(value):
    parsed = ipaddress.ip_address(value)
    if getattr(parsed, "scope_id", None):
        raise ValueError("invalid SSH address")
    return str(parsed)


def subject(value, reason):
    if not isinstance(value, bytes) or len(value) != 33 or value[:1] not in (b"b", b"i") or reason not in REASONS:
        raise ValueError("invalid permanent block")
    return value


def export(web, ssh, out):
    def emit(*fields):
        out.write(json.dumps(fields, separators=(",", ":")) + "\n")

    def open_db(path):
        return sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=ro", uri=True, timeout=5)

    with closing(open_db(web)) as website, closing(open_db(ssh)) as sshd:
        website.execute("BEGIN")
        sshd.execute("BEGIN")
        if website.execute("PRAGMA user_version").fetchone()[0] != 1:
            raise ValueError("unrecognized visitor schema")
        keys = website.execute("SELECT key FROM signing_key WHERE slot=1").fetchall()
        if len(keys) != 1 or not isinstance(keys[0][0], bytes) or len(keys[0][0]) != 32:
            raise ValueError("invalid signing material")
        emit(MAGIC, keys[0][0].hex())
        web_count = ssh_count = 0
        for val, reason in website.execute("SELECT subject,reason FROM permanent_blocks ORDER BY subject"):
            emit("web", subject(val, reason).hex(), reason)
            web_count += 1
        for (ip,) in sshd.execute("SELECT ip FROM bips WHERE jail='sshd' AND bantime=-1 ORDER BY ip"):
            emit("sshd", address(ip))
            ssh_count += 1
        emit("complete", web_count, ssh_count)


def restore(source, destination):
    # Never restore over a running registry. Publish validated output together.
    if destination.exists() or destination.is_symlink():
        raise ValueError("restore directory must be new")
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".ban-restore-") as tmp:
        staged = Path(tmp) / "restored"
        staged.mkdir(mode=0o700)
        web = staged / "visitors.sqlite3"
        ssh = staged / "sshd-permanent.txt"
        for f in (web, ssh):
            os.close(os.open(f, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        with closing(sqlite3.connect(web)) as db, ssh.open("w", encoding="ascii", newline="\n") as hosts:
            db.execute("CREATE TABLE signing_key (slot INTEGER PRIMARY KEY CHECK(slot=1), key BLOB NOT NULL CHECK(length(key)=32))")
            db.execute("CREATE TABLE permanent_blocks (subject BLOB PRIMARY KEY CHECK(length(subject)=33), reason TEXT NOT NULL CHECK(reason IN ('reader','studio','migrated'))) WITHOUT ROWID")
            db.execute("PRAGMA user_version=1")
            head = json.loads(source.readline(256))
            if not isinstance(head, list) or len(head) != 2 or head[0] != MAGIC or not re.fullmatch("[a-f0-9]{64}", head[1]):
                raise ValueError("invalid security archive header")
            db.execute("INSERT INTO signing_key VALUES (1,?)", (bytes.fromhex(head[1]),))
            wc = sc = 0
            while True:
                raw = source.readline(256)
                if not raw or not raw.endswith("\n"):
                    raise ValueError("truncated security archive")
                row = json.loads(raw)
                if not isinstance(row, list) or not row:
                    raise ValueError("invalid security record")
                if row[0] == "complete" and len(row) == 3 and all(type(n) is int for n in row[1:]) and row[1:] == [wc, sc]:
                    if source.read(1):
                        raise ValueError("data after final count")
                    break
                if row[0] == "sshd" and len(row) == 2:
                    hosts.write(address(row[1]) + "\n")
                    sc += 1
                elif row[0] == "web" and len(row) == 3:
                    db.execute("INSERT INTO permanent_blocks VALUES (?,?)", (subject(bytes.fromhex(row[1]), row[2]), row[2]))
                    wc += 1
                else:
                    raise ValueError("invalid archive record")
            db.commit()
            if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise ValueError("restored registry failed validation")
        staged.rename(destination)
    return wc, sc


def apply_ssh(path):
    args = ["/usr/bin/fail2ban-client"]
    if subprocess.check_output([*args, "get", "sshd", "bantime"]).strip() != b"-1":
        raise ValueError("configure permanent sshd bans before restoring")
    with path.open(encoding="ascii") as f:
        ips = {address(row.strip()) for row in f}
    for ip in sorted(ips):
        subprocess.run([*args, "set", "sshd", "banip", ip], check=True, stdout=subprocess.DEVNULL)
    active = set(subprocess.check_output([*args, "get", "sshd", "banip"], text=True).split())
    if not ips.issubset(active):
        raise ValueError("restored bans not all active")
    return len(ips)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="operation", required=True)
    sub.add_parser("export")
    sub.add_parser("restore").add_argument("destination", type=Path)
    sub.add_parser("apply-ssh").add_argument("restored_file", type=Path)
    args = parser.parse_args()
    if args.operation == "export":
        export(VISITORS, FAIL2BAN, sys.stdout)
    elif args.operation == "restore":
        w, s = restore(sys.stdin, args.destination)
        print(f"Verified restored permanent bans: web {w}, SSH {s}.")
    else:
        print(f"Verified active permanent SSH bans: {apply_ssh(args.restored_file)}.")
