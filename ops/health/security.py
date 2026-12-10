"""Publish redacted availability and security signals for the restricted observer."""
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
import integrity
import web_audit


STATE = Path("/var/lib/asmblog-security-watch/status.json")
SIGNAL = Path("/var/lib/asmblog-monitor-signal/signal.json")
HEALTH = Path("/var/lib/asmblog-health/status.json")
DOMAIN_STATUS = Path("/var/lib/asmblog-domain-watch/status.json")
DOMAIN_ISSUES = {
    "domain_dns": "public DNS differs from the configured site records",
    "domain_dns_probe": "public DNS checks are unavailable or incomplete",
}
BAN_BACKUP = Path("/var/lib/asmblog-ban-backup")
TRUSTED = Path("/etc/asmblog-watch/admin-source")
ACCESS = Path("/var/log/caddy/asmblog-access.log")
EVENTS = ("new_admin_login", *web_audit.EVENTS)


def read_json(path):
    with path.open(encoding="utf-8") as stream:
        result = json.loads(stream.read(16384))
    if not isinstance(result, dict):
        raise ValueError("invalid status")
    return result


def domain_issues(now):
    try:
        # systemd owns the StateDirectory symlink for the DynamicUser. Open the
        # final file without following links created by the unprivileged writer.
        path = DOMAIN_STATUS.parent.resolve(strict=True) / DOMAIN_STATUS.name
        report = json.loads(integrity.read_file(path, 4096))
        checked = report["checked_at"]
        issues = report["issues"]
        if (type(checked) is not int or not 0 <= now - checked <= 720
                or not isinstance(issues, dict)
                or any(key not in DOMAIN_ISSUES or not isinstance(message, str) or not message
                       for key, message in issues.items())):
            raise ValueError("invalid domain status")
        return {key: DOMAIN_ISSUES[key] for key in issues}
    except (OSError, KeyError, ValueError, TypeError, RuntimeError):
        return {"domain_dns_probe": DOMAIN_ISSUES["domain_dns_probe"]}


def ban_backup_issue(now):
    try:
        recorded = (BAN_BACKUP / ".last-success").lstat()
        if not stat.S_ISREG(recorded.st_mode) or not 0 <= now - recorded.st_mtime <= 2100:
            return "permanent ban backup check is stale"
        # A fresh daily file is required even when the block lists were unchanged.
        latest = max(BAN_BACKUP.glob("asmblog-????????.tar.gz.cms")).lstat()
        if not stat.S_ISREG(latest.st_mode) or not latest.st_size or not 0 <= now - latest.st_mtime <= 129600:
            return "sealed permanent ban backup is missing or stale"
    except (OSError, ValueError):
        return "sealed permanent ban backup is unavailable"
    return None


def journal(pattern, since, count):
    command = ["/usr/bin/journalctl", "-q", "--no-pager", "-u", "ssh.service", "-u", "asmblog-phone-ssh.service",
               "--since", "@" + str(since), "-n", str(count), "--grep", pattern,
               "-o", "json", "--output-fields=MESSAGE"]
    result = subprocess.run(command, timeout=8, capture_output=True)
    if result.returncode == 1 and not result.stderr and not result.stdout:
        return
    result.check_returncode()
    for line in result.stdout.splitlines():
        if line.startswith(b"{"):
            row = json.loads(line)
            if isinstance(row.get("MESSAGE"), str):
                yield int(row["__REALTIME_TIMESTAMP"]) // 1000000, row["MESSAGE"]


def ssh_checks(now, since, events, issues):
    trusted = {ipaddress.ip_address(line) for line in TRUSTED.read_text().splitlines() if line}
    for stamp, message in journal("^Accepted .* for root from ", since, 256):
        source = re.search(r" for root from (\S+) port ", message)
        if source and ipaddress.ip_address(source[1]) not in trusted and stamp <= now:
            events["new_admin_login"] = max(events["new_admin_login"], stamp)
    if sum(1 for _ in journal("^Failed password ", now - 300, 12)) >= 12:
        issues["ssh_failures"] = "repeated SSH password failures in the last five minutes"


def ssh_guard_ready():
    # The jail's action is loaded even before the first ban creates the nftables set.
    command = ["/usr/bin/fail2ban-client", "get", "sshd", "action", "nftables-multiport", "actionban"]
    try:
        result = subprocess.run(command, timeout=4, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return False
    return bool(result.stdout.strip())


def web_checks(now, since, events, issues):
    checkpoint = STATE.with_name("web-cursor.json")
    try:
        with checkpoint.open(encoding="ascii") as f:
            previous = json.loads(f.read(65536))
        if not isinstance(previous, dict) or not isinstance(previous.get("position"), dict):
            raise ValueError("invalid audit checkpoint")
    except FileNotFoundError:
        previous = {}
    except (ValueError, UnicodeError):
        previous = {"last_gap": now}
    state, web_issues = web_audit.scan(ACCESS, previous, now)
    # Checkpoint the events and their byte position together. A crash before the
    # public status write simply republishes these event times on the next run.
    publish(checkpoint, state, 0o600)
    for name, stamp in state["events"].items():
        if stamp:
            events[name] = max(events.get(name, 0), stamp)
    issues.update(web_issues)


def publish(path, value, mode):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8") as f:
        tmp = Path(f.name)
        try:
            if hasattr(os, "fchmod"):
                os.fchmod(f.fileno(), mode)
            json.dump(value, f, sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def main():
    now = int(time.time())
    try:
        old = read_json(STATE)
    except (OSError, ValueError):
        old = {}
    previous = old.get("security_events", {})
    events = {key: previous.get(key, 0) for key in EVENTS}
    since = max(now - 86400, min(now - 300, old.get("checked_at", now)))
    issues = domain_issues(now)
    backup_problem = ban_backup_issue(now)
    if backup_problem:
        issues["permanent_backup"] = backup_problem
    try:
        health = read_json(HEALTH)
        if not 0 <= now - health["checked_at"] <= 900:
            raise ValueError("outdated")
        issues.update(health["issues"])
    except (OSError, TypeError, ValueError, KeyError):
        issues["health_monitor"] = "health report missing or stale"
    try:
        ssh_checks(now, since, events, issues)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        issues["ssh_audit"] = "SSH security events unavailable"
    try:
        web_checks(now, since, events, issues)
    except (OSError, EOFError, ValueError, TypeError, KeyError, zlib.error):
        issues["web_audit"] = "web access audit unavailable"
    if not integrity.valid():
        issues["integrity"] = "deployed files differ from the recorded baseline or cannot be verified"
    if not ssh_guard_ready():
        issues["ssh_guard"] = "SSH jail or its nftables ban action is unavailable"
    # Hold short security incidents across several independent provider polls.
    alarm = max(old.get("alarm_until", 0), max(events.values()) + 1200)
    if issues or any(events[k] > previous.get(k, 0) for k in EVENTS):
        alarm = max(alarm, now + 1200)
    elif alarm <= now:
        alarm = 0
    state = {"checked_at": now, "issues": issues, "security_events": events, "alarm_until": alarm}
    publish(STATE, state, 0o640)
    publish(SIGNAL, {"checked_at": now, "alarm_until": alarm}, 0o644)
    if issues.keys() != old.get("issues", {}).keys() or events != previous:
        print("Security watch: issues=" + (",".join(sorted(issues)) or "none") +
              " events=" + (",".join(k for k in EVENTS if events[k] > previous.get(k, 0)) or "none"))


if __name__ == "__main__":
    main()
