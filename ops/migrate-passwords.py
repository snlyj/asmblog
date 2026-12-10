"""Upgrade existing website password verifiers while author writes are stopped."""
import argparse
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile


LEGACY = re.compile(rb"[a-fA-F0-9]{64}")
CURRENT = re.compile(rb"s256:\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}")
STUDIO = re.compile(rb"^([ \t]*studio_pass_sha256[ \t]*=[ \t]*)(.*?)([ \t]*\r?)$", re.M | re.I)
ARTICLE = re.compile(rb"^([ \t]*password_sha256[ \t]*:[ \t]*)(.*?)([ \t]*\r?)$", re.M | re.I)
DELIMITER = re.compile(rb"^[ \t]*---[ \t]*\r?$", re.M)


def update_file(path, binary, check, article):
    before = path.lstat()
    if (not stat.S_ISREG(before.st_mode) or before.st_nlink != 1
            or path.parent.resolve() != path.parent or before.st_size > 8 * 1024 * 1024):
        raise ValueError("Unexpected input file")
    data = path.read_bytes()
    end = len(data)
    if article:
        if not data.startswith((b"---\n", b"---\r\n")):
            return 0
        close = DELIMITER.search(data, data.index(b"\n") + 1)
        if close is None:
            return 0
        end = close.start()
    fields = ARTICLE if article else STUDIO
    changes = 0

    def replace(match):
        nonlocal changes
        value = match[2]
        quote = b""
        if len(value) >= 2 and value[0:1] == value[-1:] and value[0:1] in (b"'", b'"'):
            quote, value = value[0:1], value[1:-1]
        if not value or CURRENT.fullmatch(value):
            return match[0]
        if not LEGACY.fullmatch(value):
            raise ValueError("Unsupported or malformed password verifier; review before migrating")
        changes += 1
        if check:
            return match[0]
        result = subprocess.run([binary, "hash-pass", "--wrap-sha256-stdin"],
                                input=value, stdout=subprocess.PIPE, check=True, timeout=10)
        key, sep, encoded = result.stdout.rstrip(b"\n").partition(b" = ")
        if key != b"studio_pass_sha256" or not sep or not CURRENT.fullmatch(encoded):
            raise ValueError("Password verifier generation failed")
        return match[1] + quote + encoded + quote + match[3]

    new = fields.sub(replace, data[:end]) + data[end:]
    if not changes or check:
        return changes
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".verifier-")
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(new)
            stream.flush()
            entry = os.fstat(stream.fileno())
            if (entry.st_uid, entry.st_gid) != (before.st_uid, before.st_gid):
                os.fchown(stream.fileno(), before.st_uid, before.st_gid)
            os.fchmod(stream.fileno(), stat.S_IMODE(before.st_mode))
            os.fsync(stream.fileno())
        now = path.lstat()
        if (now.st_dev, now.st_ino, now.st_ctime_ns) != (before.st_dev, before.st_ino, before.st_ctime_ns):
            raise RuntimeError("File changed during migration")
        os.replace(name, path)
        parent = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        Path(name).unlink(missing_ok=True)
    return changes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, required=True)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--check", action="store_true", help="report remaining legacy verifiers without changing them")
    args = parser.parse_args()
    site, binary = args.site.resolve(), args.binary.resolve()
    posts = site / "content" / "posts"
    if not posts.is_dir() or posts != posts.resolve():
        raise ValueError("Unexpected posts directory")
    files = [(site / "config.ini", False)] + [(p, True) for p in sorted(posts.glob("*.md")) if not p.name.startswith(".")]
    pending = sum(update_file(p, binary, True, article) for p, article in files)
    if args.check:
        print("Legacy verifiers:", pending)
        return 1 if pending else 0
    changed = sum(update_file(p, binary, False, article) for p, article in files)
    print("Upgraded verifiers:", changed)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
