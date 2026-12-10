"""Check deployed site code against the administrator's explicitly recorded baseline."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile


BASELINE = Path("/etc/asmblog-watch/integrity.json")
THEME = Path("/home/ubuntu/asmblog/site/themes/sky-ribbon")
BINARY = Path("/usr/local/bin/asmblog")
FILES = (
    BINARY,
    Path("/usr/lib/asmblog-trafficgate/gate.py"),
    Path("/usr/lib/asmblog-trafficgate/challenge.py"),
    Path("/usr/lib/asmblog-trafficgate/visitors.py"),
    Path("/usr/lib/asmblog-trafficgate/studio_mfa.py"),
    Path("/etc/systemd/system/asmblog-trafficgate.service"),
    Path("/etc/systemd/system/asmblog.service.d/40-rootfs.conf"),
    Path("/etc/systemd/system/caddy.service.d/65-visitor-admin.conf"),
    Path("/usr/local/lib/asmblog-health/check.py"),
    Path("/usr/local/lib/asmblog-health/security.py"),
    Path("/usr/local/lib/asmblog-health/integrity.py"),
    Path("/usr/local/lib/asmblog-health/domain.py"),
    Path("/usr/local/lib/asmblog-health/web_audit.py"),
    Path("/usr/local/lib/asmblog-health/ban_recovery.py"),
    Path("/usr/local/lib/asmblog-health/backup-bans.sh"),
    Path("/usr/local/sbin/asmblog-read-backup"),
    Path("/etc/systemd/system/asmblog-ban-backup.service"),
    Path("/etc/systemd/system/asmblog-ban-backup.timer"),
    Path("/etc/systemd/system/asmblog-domain-watch.service"),
    Path("/etc/systemd/system/asmblog-domain-watch.timer"),
    Path("/etc/caddy/Caddyfile"),
    Path("/etc/caddy/asmblog-security.caddy"),
    Path("/etc/caddy/asmblog-password-result.route"),
    Path("/etc/caddy/asmblog-trafficgate.caddy"),
    Path("/etc/caddy/asmblog-http-limits.caddy"),
    Path("/etc/caddy/asmblog-watch-external.route"),
    Path("/etc/asmblog/ingress.nft"),
    Path("/etc/ssh/sshd_config.d/05-asmblog-limits.conf"),
    Path("/etc/fail2ban/jail.d/55-asmblog-sshd.local"),
    THEME / "layout.html", THEME / "index.html", THEME / "header.html", THEME / "footer.html",
    THEME / "post.html", THEME / "studio.html",
    THEME / "static/sky-ribbon.css", THEME / "static/sky-ribbon.js",
    THEME / "static/sky-theme-init.js", THEME / "static/studio.js",
)


def open_file(path):
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    if os.open not in os.supports_dir_fd:
        # Windows local fixtures. The Linux service walks each component by directory descriptor.
        if path.is_symlink() or any(parent.is_symlink() for parent in path.parents):
            raise ValueError("unexpected symlink")
        return os.open(path, flags | getattr(os, "O_BINARY", 0))
    directory_flags = flags | os.O_DIRECTORY
    parent = os.open(path.anchor, directory_flags)
    try:
        for component in path.parts[1:-1]:
            child = os.open(component, directory_flags, dir_fd=parent)
            os.close(parent)
            parent = child
        return os.open(path.name, flags, dir_fd=parent)
    finally:
        os.close(parent)


def admin_owned(entry):
    return os.name != "posix" or entry.st_uid == 0


def read_file(path, limit, private=False):
    with os.fdopen(open_file(path), "rb") as stream:
        entry = os.fstat(stream.fileno())
        if not stat.S_ISREG(entry.st_mode) or not 0 < entry.st_size <= limit:
            raise ValueError(f"invalid file type or size: {path}")
        if private and (not admin_owned(entry) or entry.st_nlink != 1
                        or os.name == "posix" and entry.st_mode & 0o077):
            raise ValueError("unsafe integrity baseline permissions")
        data = stream.read(entry.st_size + 1)
        after = os.fstat(stream.fileno())
        if len(data) != entry.st_size or after.st_ctime_ns != entry.st_ctime_ns:
            raise ValueError(f"file changed while reading: {path}")
        return data


def snapshot():
    hashes = {}
    for path in FILES:
        limit = 8 * 1024 * 1024 if path == BINARY else 1024 * 1024
        hashes[str(path)] = hashlib.sha256(read_file(path, limit)).hexdigest()
    return hashes


def check_directory():
    parent = BASELINE.parent.lstat()
    if (not stat.S_ISDIR(parent.st_mode) or not admin_owned(parent)
            or os.name == "posix" and parent.st_mode & 0o022):
        raise ValueError("unsafe integrity baseline directory")


def valid():
    try:
        check_directory()
        expected = json.loads(read_file(BASELINE, 16384, private=True))
        return isinstance(expected, dict) and expected == snapshot()
    except (OSError, ValueError, RecursionError):
        return False


def record():
    if not hasattr(os, "geteuid") or os.geteuid() != 0:
        raise PermissionError("recording requires root")
    check_directory()
    hashes = snapshot()
    # mkstemp creates the new baseline with mode 0600, including on replacement.
    fd, temporary = tempfile.mkstemp(dir=BASELINE.parent)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as stream:
            json.dump(hashes, stream, indent=2, sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, BASELINE)
    finally:
        Path(temporary).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", action="store_true", help="record the reviewed installation as root")
    if parser.parse_args().record:
        try:
            record()
        except (OSError, ValueError) as error:
            sys.exit(f"Could not record integrity baseline: {error}")
    else:
        sys.exit(0 if valid() else 1)
