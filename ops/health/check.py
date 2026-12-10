"""Read-only host checks for the deployed AsmBlog service."""
import http.client
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit


UNITS = ("asmblog.service", "caddy.service", "asmblog-trafficgate.service", "asmblog-ingress.service")
EXPORT = Path("/run/asmblog-health-export.cms")
STATUS = Path("/var/lib/asmblog-health/status.json")
MAX_PAGE = 2 * 1024 * 1024
MAX_BACKUP_AGE = 36 * 3600
REMINDER = 6 * 3600


def homepage_response(response):
    if response.status == 303 and response.getheader("Location", "").partition("?")[0] == "/__verify/":
        return "visitor verification required on loopback; inspect gate policy"
    if response.status != 200:
        return f"homepage returned HTTP {response.status}; inspect Caddy and AsmBlog"
    if response.getheader("Content-Type", "").partition(";")[0].strip().lower() != "text/html":
        return "unexpected homepage content type; inspect Caddy routing"
    if response.length is not None and response.length > MAX_PAGE:
        return "homepage exceeds the 2 MiB check limit"
    body = response.read(MAX_PAGE + 1)
    if len(body) > MAX_PAGE:
        return "homepage exceeds the 2 MiB check limit"
    if response.length or not body.rstrip().endswith(b"</html>"):
        return "incomplete homepage; inspect rendered output"
    # Elements shared by the two shipped index templates and absent from other pages.
    if b'class="hero-sub"' not in body or b'<section class="post-list' not in body:
        return "homepage template markers missing; inspect routing and active theme"
    return None


def probe_homepage(host, port=443, context=None):
    context = context or ssl.create_default_context()
    # Connect only to loopback. SNI, certificate verification, and HTTP Host use the site name.
    with socket.create_connection(("127.0.0.1", port), timeout=4) as raw:
        with context.wrap_socket(raw, server_hostname=host) as tls:
            connection = http.client.HTTPSConnection(host, port, timeout=4, context=context)
            connection.sock = tls
            try:
                connection.request("GET", "/", headers={"Accept": "text/html", "Connection": "close",
                                                        "User-Agent": "AsmBlog-Health/1"})
                with connection.getresponse() as response:
                    return homepage_response(response)
            finally:
                connection.close()


def http_deadline(*_):
    raise TimeoutError


def check_homepage(origin):
    try:
        url = urlsplit(origin)
        if (url.scheme != "https" or not url.hostname or url.username is not None
                or url.password is not None or url.port not in (None, 443)
                or url.path not in ("", "/") or url.query or url.fragment):
            return "configure ASMBLOG_ORIGIN as the public HTTPS origin"
        host = url.hostname.encode("idna").decode("ascii")
    except (ValueError, UnicodeError):
        return "invalid ASMBLOG_ORIGIN"
    # A peer sending a byte at a time can outlive a per-socket timeout.
    signal.signal(signal.SIGALRM, http_deadline)
    signal.alarm(10)
    try:
        return probe_homepage(host)
    except ssl.SSLCertVerificationError:
        return "TLS certificate verification failed; inspect certificate, trust and host clock"
    except TimeoutError:
        return "HTTPS request timed out; inspect Caddy, gate and AsmBlog"
    except (OSError, http.client.HTTPException, ValueError):
        return "HTTPS connection or response failed; inspect Caddy, gate and AsmBlog"
    finally:
        signal.alarm(0)


def check_backup(path, now):
    try:
        entry = path.lstat()
    except OSError:
        return "published encrypted backup unavailable; inspect backup job and export mount"
    if not stat.S_ISREG(entry.st_mode) or entry.st_size == 0:
        return "encrypted backup publication is missing or empty; inspect backup job"
    if entry.st_mtime > now + 300:
        return "encrypted backup timestamp is in the future; inspect host clock"
    if now - entry.st_mtime > MAX_BACKUP_AGE:
        return "published encrypted backup is over 36 hours old; inspect backup job"
    return None


def check_disk(path):
    try:
        usage = shutil.disk_usage(path)
    except OSError:
        return "cannot measure filesystem capacity"
    if usage.free < 512 * 1024 * 1024 or usage.free * 100 < usage.total * 10:
        return "available space below 512 MiB or 10 percent; inspect filesystem usage"
    return None


def check_unit(unit):
    try:
        result = subprocess.run(["/usr/bin/systemctl", "--quiet", "is-active", unit],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=3)
    except (OSError, subprocess.TimeoutExpired):
        return "systemd state unavailable; inspect system manager"
    if result.returncode != 0:
        return "unit is not active; inspect unit status and journal"
    return None


def previous_status(path):
    try:
        with path.open(encoding="utf-8") as stream:
            state = json.loads(stream.read(16384))
        if (not isinstance(state, dict) or not isinstance(state.get("issues"), dict)
                or type(state.get("reported_at")) is not int):
            raise ValueError
        return state
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        print("health history unreadable; rebuilding from current checks", flush=True)
    return {"issues": {}, "reported_at": 0}


def record(path, checks, now):
    old = previous_status(path)
    issues = {key: value for key, value in checks.items() if value}
    reported = old["reported_at"]
    remind = now < reported or now - reported >= REMINDER
    for key, reason in checks.items():
        if reason and (reason != old["issues"].get(key) or remind):
            print(f"ALERT {key} {reason}", flush=True)
        elif reason is None and key in old["issues"]:
            print(f"RECOVERED {key}", flush=True)
    if issues != old["issues"] or remind:
        reported = now
    state = {"checked_at": now, "issues": issues, "reported_at": reported}
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", encoding="utf-8",
                                     delete=False) as stream:
        tmp = Path(stream.name)
        try:
            json.dump(state, stream, sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            stream.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return bool(issues)


def main():
    now = int(time.time())
    checks = {unit: check_unit(unit) for unit in UNITS}
    checks["homepage"] = check_homepage(os.environ.get("ASMBLOG_ORIGIN", ""))
    checks["backup"] = check_backup(EXPORT, now)
    checks["disk"] = check_disk("/")
    if EXPORT.exists() and EXPORT.stat().st_dev != os.stat("/").st_dev:
        checks["export_disk"] = check_disk(EXPORT)
    else:
        checks["export_disk"] = None
    try:
        return int(record(STATUS, checks, now))
    except OSError:
        print("ALERT monitor cannot update status file; inspect state directory and disk space",
              file=sys.stderr, flush=True)
        return 2


if __name__ == "__main__":
    sys.exit(main())
