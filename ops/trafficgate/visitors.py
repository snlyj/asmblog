"""Short-lived, first-party browser marks and the author's visitor list."""
import hashlib
import hmac
import ipaddress
import os
import re
import secrets
import sqlite3
import stat
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path


COOKIE_NAME = "__Host-asm_visitor"
DAY = 86400
COOKIE_MAX_AGE = 30 * DAY
UPDATE_INTERVAL = 900
FAILURE_WINDOW = 3600
FAILURE_LIMIT = 4
PERMANENT = -1
DEFAULT_DIR = Path("/var/lib/asmblog-visitors")
ID_PATTERN = re.compile(r"[0-9a-f]{32}")
TOKEN_PATTERN = re.compile(r"v1\.([0-9]{1,12})\.([0-9a-f]{32})\.([0-9a-f]{64})")


class RegistryError(RuntimeError):
    pass


@dataclass(frozen=True)
class Visit:
    visitor_id: str | None
    set_cookie: str | None
    banned_until: int = 0


# Match only recognized names. Never copy a user-provided model, comment or
# version string into the registry; the major version is bounded numeric data.
_BROWSERS = (
    ("Edge", r"(?:Edg|EdgA|EdgiOS|Edge)/(\d{1,3})\b"),
    ("Opera", r"(?:OPR|OPiOS)/(\d{1,3})\b"),
    ("Samsung Internet", r"SamsungBrowser/(\d{1,3})\b"),
    ("Firefox", r"(?:Firefox|FxiOS)/(\d{1,3})\b"),
    ("Chrome", r"(?:Chrome|CriOS|Chromium)/(\d{1,3})\b"),
    ("Safari", r"Version/(\d{1,3})\b[^\r\n]*\bSafari/"),
)
_BROWSERS = tuple((name, re.compile(pattern)) for name, pattern in _BROWSERS)


def browser_details(agent):
    agent = agent[:512] if isinstance(agent, str) else ""
    browser = "Unknown"
    for name, pattern in _BROWSERS:
        match = pattern.search(agent)
        if match:
            browser = name + " " + str(int(match[1]))
            break
    if "iPad" in agent:
        return browser, "iPadOS", "Tablet"
    if "iPhone" in agent or "iPod" in agent:
        return browser, "iOS", "Phone"
    if "Android" in agent:
        device = "Phone" if "Mobile" in agent else "Tablet"
        if "TV" in agent or "AFT" in agent:
            device = "TV"
        return browser, "Android", device
    if "Tablet" in agent:
        return browser, "Windows" if "Windows" in agent else "Unknown", "Tablet"
    for marker, platform in (("CrOS", "ChromeOS"), ("Windows", "Windows"),
                             ("Macintosh", "macOS"), ("Linux", "Linux")):
        if marker in agent:
            return browser, platform, "Desktop"
    return browser, "Unknown", "Unknown"


class VisitorRegistry:
    def __init__(self, directory=DEFAULT_DIR, *, clock=time.time, max_rows=40000, max_pending=8192):
        if any(type(limit) is not int or limit < 1 for limit in (max_rows, max_pending)):
            raise ValueError("invalid visitor capacity")
        self._clock = clock
        self._max_rows = max_rows
        self._max_pending = max_pending
        self._lock = threading.Lock()
        self._next_cleanup = 0
        self._db = None
        try:
            directory = Path(directory)
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            if os.name == "posix" and directory.stat().st_mode & 0o077:
                raise RegistryError("visitor directory permissions are not private")
            path = directory / "visitors.sqlite3"
            flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
            fd = os.open(path, flags, 0o600)
            try:
                entry = os.fstat(fd)
                if not stat.S_ISREG(entry.st_mode) or entry.st_nlink != 1 or (os.name == "posix" and entry.st_mode & 0o077):
                    raise RegistryError("unsafe visitor database file")
            finally:
                os.close(fd)
            self._db = sqlite3.connect(path, timeout=2, check_same_thread=False)
            self._db.row_factory = sqlite3.Row
            self._db.execute("PRAGMA secure_delete=ON")
            with self._db:
                self._db.execute("BEGIN IMMEDIATE")
                self._db.execute("CREATE TABLE IF NOT EXISTS signing_key (slot INTEGER PRIMARY KEY CHECK(slot=1), key BLOB NOT NULL CHECK(length(key)=32))")
                self._db.execute("""CREATE TABLE IF NOT EXISTS visitors (
                    id TEXT PRIMARY KEY, browser TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL,
                    first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, banned_until INTEGER NOT NULL DEFAULT 0)""")
                self._db.execute("CREATE INDEX IF NOT EXISTS recent ON visitors(last_seen DESC, id)")
                self._db.execute("""CREATE TABLE IF NOT EXISTS permanent_blocks (
                    subject BLOB PRIMARY KEY CHECK(length(subject)=33), reason TEXT NOT NULL
                    CHECK(reason IN ('studio','reader','migrated'))) WITHOUT ROWID""")
                self._db.execute("""CREATE TABLE IF NOT EXISTS password_failures (
                    subject BLOB NOT NULL, purpose TEXT NOT NULL, first_failure INTEGER NOT NULL,
                    failures INTEGER NOT NULL, PRIMARY KEY(subject,purpose)) WITHOUT ROWID""")
                self._db.execute("CREATE INDEX IF NOT EXISTS first_failure ON password_failures(first_failure)")
                row = self._db.execute("SELECT key FROM signing_key WHERE slot=1").fetchone()
                if row is None:
                    if (self._db.execute("SELECT 1 FROM visitors LIMIT 1").fetchone()
                            or self._db.execute("SELECT 1 FROM permanent_blocks LIMIT 1").fetchone()
                            or self._db.execute("SELECT 1 FROM password_failures LIMIT 1").fetchone()):
                        raise RegistryError("visitor signing key missing")
                    self._key = secrets.token_bytes(32)
                    self._db.execute("INSERT INTO signing_key VALUES(1,?)", (self._key,))
                else:
                    self._key = row[0]
                    if not isinstance(self._key, bytes) or len(self._key) != 32:
                        raise RegistryError("invalid visitor signing key")
                self._block_key = hmac.digest(self._key, b"asmblog-block-ledger-v1", "sha256")
                self._migrate_blocks()
            self.maintenance()
        except (sqlite3.Error, OSError, RegistryError) as err:
            if self._db is not None:
                self._db.close()
            raise RegistryError("visitor registry unavailable") from err

    def close(self):
        with self._lock:
            self._db.close()

    @contextmanager
    def _access(self):
        with self._lock:
            try:
                with self._db:
                    yield self._db
            except sqlite3.Error as err:
                raise RegistryError("visitor registry unavailable") from err

    def _sign(self, visitor_id, now):
        body = f"v1.{now}.{visitor_id}"
        sig = hmac.new(self._key, body.encode("ascii"), hashlib.sha256).hexdigest()
        return body + "." + sig

    def _authenticated(self, value, now):
        if not isinstance(value, str) or len(value) > 114:
            return None
        match = TOKEN_PATTERN.fullmatch(value)
        if not match:
            return None
        issued = int(match[1])
        if now < issued:
            return None
        if not hmac.compare_digest(value, self._sign(match[2], issued)):
            return None
        return match[2], issued

    def cookie_id(self, cookie_value):
        now = int(self._clock())
        verified = self._authenticated(cookie_value, now)
        return verified[0] if verified and now - verified[1] < COOKIE_MAX_AGE else None

    def _browser_subject(self, visitor_id):
        return b"b" + hmac.digest(self._block_key, b"browser\0" + bytes.fromhex(visitor_id), "sha256")

    def _ip_subject(self, address):
        if address is None:
            return None
        ip = ipaddress.ip_address(address)
        if isinstance(ip, ipaddress.IPv6Address):
            if ip.scope_id:
                raise ValueError("expected an unscoped client address")
            ip = ip.ipv4_mapped or ip
        if ip.is_loopback:
            return None
        return b"i" + hmac.digest(self._block_key, b"ip\0" + ip.packed, "sha256")

    def _migrate_blocks(self):
        version = self._db.execute("PRAGMA user_version").fetchone()[0]
        if version == 1:
            return
        if version != 0:
            raise RegistryError("unrecognized visitor database version")
        now = int(self._clock())
        active = self._db.execute("SELECT id FROM visitors WHERE banned_until>?", (now,))
        self._db.executemany("INSERT OR IGNORE INTO permanent_blocks VALUES(?,'migrated')",
                             ((self._browser_subject(row[0]),) for row in active))
        # The old registry never stored client addresses. Only the signed
        # browser marks of active historical bans can be carried forward.
        self._db.execute("UPDATE visitors SET banned_until=0 WHERE banned_until!=0")
        self._db.execute("PRAGMA user_version=1")

    def record_failure(self, address, cookie_value, purpose):
        """One confirmed incorrect credential, forwarded by the trusted origin."""
        if purpose not in ("studio", "reader"):
            raise ValueError("invalid credential purpose")
        ip_key = self._ip_subject(address)
        if ip_key is None:
            return False
        now = int(self._clock())
        verified = self._authenticated(cookie_value, now)
        browser_key = self._browser_subject(verified[0]) if verified else None
        keys = [ip_key]
        if browser_key and now - verified[1] < COOKIE_MAX_AGE:
            keys.append(browser_key)
        with self._access() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM permanent_blocks WHERE subject IN (?,?)",
                          (ip_key, browser_key)).fetchone():
                return True  # A replay cannot spread an existing ban to a new network or browser.
            cutoff = now - FAILURE_WINDOW
            db.execute("DELETE FROM password_failures WHERE first_failure<=?", (cutoff,))
            counts = dict(db.execute("""SELECT subject,failures FROM password_failures
                WHERE subject IN (?,?) AND purpose=?""", (ip_key, keys[-1], purpose)).fetchall())
            if any(n >= FAILURE_LIMIT - 1 for n in counts.values()):
                db.executemany("INSERT INTO permanent_blocks VALUES(?,?)", ((key, purpose) for key in keys))
                db.execute("DELETE FROM password_failures WHERE subject IN (?,?)", (ip_key, keys[-1]))
                return True
            count = db.execute("SELECT count(*) FROM password_failures").fetchone()[0]
            available = self._max_pending - count
            tracked = False
            for key in keys:
                if key in counts:
                    db.execute("UPDATE password_failures SET failures=failures+1 WHERE subject=? AND purpose=?",
                               (key, purpose))
                elif available > 0:
                    db.execute("INSERT INTO password_failures VALUES(?,?,?,1)", (key, purpose, now))
                    available -= 1
                else:
                    continue
                tracked = True
            if not tracked:
                raise RegistryError("credential failure counters are busy")
        return False

    def clear_studio_failures(self, address, cookie_value):
        ip_key = self._ip_subject(address)
        if ip_key is not None:
            now = int(self._clock())
            verified = self._authenticated(cookie_value, now)
            browser_key = self._browser_subject(verified[0]) if verified else None
            with self._access() as db:
                db.execute("BEGIN IMMEDIATE")
                if db.execute("SELECT 1 FROM permanent_blocks WHERE subject IN (?,?)",
                              (ip_key, browser_key)).fetchone():
                    return True
                if verified and now - verified[1] >= COOKIE_MAX_AGE:
                    browser_key = None
                db.execute("DELETE FROM password_failures WHERE purpose='studio' AND subject IN (?,?)",
                           (ip_key, browser_key))
        return False

    def maintenance(self):
        """Call from the server's periodic housekeeping, including when idle."""
        now = int(self._clock())
        with self._access() as db:
            if now < self._next_cleanup:
                return
            db.execute("DELETE FROM visitors WHERE last_seen<=?", (now - COOKIE_MAX_AGE,))
            db.execute("DELETE FROM password_failures WHERE first_failure<=?", (now - FAILURE_WINDOW,))
            self._next_cleanup = now + UPDATE_INTERVAL

    def visit(self, cookie_value, user_agent, *, create=True, address=None):
        now = int(self._clock())
        verified = self._authenticated(cookie_value, now)
        ip_key = self._ip_subject(address)
        browser_key = self._browser_subject(verified[0]) if verified else None
        with self._access() as db:
            matched = {row[0] for row in db.execute("SELECT subject FROM permanent_blocks WHERE subject IN (?,?)",
                                                    (ip_key, browser_key))}
            if browser_key in matched:
                visitor_id, issued = verified
                renew = self._sign(visitor_id, now) if now - issued >= DAY else None
                return Visit(visitor_id, renew, PERMANENT)
            if ip_key in matched:
                return Visit(None, None, PERMANENT)
            if not verified or now - verified[1] >= COOKIE_MAX_AGE:
                return Visit(None, self._sign(secrets.token_hex(16), now) if create else None)
            visitor_id, issued = verified
            row = db.execute("SELECT last_seen FROM visitors WHERE id=?", (visitor_id,)).fetchone()
            if row and row["last_seen"] > now - COOKIE_MAX_AGE:
                if create and row["last_seen"] <= now - UPDATE_INTERVAL:
                    db.execute("UPDATE visitors SET browser=?,os=?,device=?,last_seen=? WHERE id=?",
                               (*browser_details(user_agent), now, visitor_id))
                renew = create and now - issued >= DAY
                return Visit(visitor_id, self._sign(visitor_id, now) if renew else None)
            db.execute("BEGIN IMMEDIATE")
            # A home page may be the only navigation. Its image or stylesheet
            # request can confirm a previously issued mark without issuing new
            # marks to unregistered resource clients. Recheck under a write
            # transaction in case a second worker confirmed this mark first.
            current = db.execute("SELECT last_seen FROM visitors WHERE id=?", (visitor_id,)).fetchone()
            if current is not None:
                if current["last_seen"] > now - COOKIE_MAX_AGE:
                    return Visit(visitor_id, None)
                db.execute("DELETE FROM visitors WHERE id=?", (visitor_id,))
            if db.execute("SELECT count(*) FROM visitors").fetchone()[0] >= self._max_rows:
                db.execute("DELETE FROM visitors WHERE id=(SELECT id FROM visitors ORDER BY last_seen ASC,id DESC LIMIT 1)")
            db.execute("INSERT INTO visitors(id,browser,os,device,first_seen,last_seen) VALUES(?,?,?,?,?,?)",
                       (visitor_id, *browser_details(user_agent), now, now))
            return Visit(visitor_id, self._sign(visitor_id, now) if create and now - issued >= DAY else None)

    @staticmethod
    def _id(value):
        if not isinstance(value, str) or not ID_PATTERN.fullmatch(value):
            raise ValueError("invalid visitor ID")
        return value

    def list_visitors(self, offset=0, limit=50, visitor_id=None, actor_id=None):
        if type(offset) is not int or not 0 <= offset <= 2147483647 or type(limit) is not int or not 1 <= limit <= 100:
            raise ValueError("invalid pagination")
        now = int(self._clock())
        where = " WHERE last_seen>?"
        args = [now - COOKIE_MAX_AGE]
        if visitor_id is not None:
            where += " AND id=?"
            args.append(self._id(visitor_id))
        with self._access() as db:
            db.execute("BEGIN")
            total = db.execute("SELECT count(*) FROM visitors" + where, args).fetchone()[0]
            rows = db.execute("SELECT * FROM visitors" + where + " ORDER BY last_seen DESC,id LIMIT ? OFFSET ?",
                              [*args, limit, offset]).fetchall()
            keys = [self._browser_subject(row["id"]) for row in rows]
            reasons = {}
            if keys:
                slots = ",".join("?" for _ in keys)
                reasons = dict(db.execute("SELECT subject,reason FROM permanent_blocks WHERE subject IN (" + slots + ")", keys))
            blocked_ips = db.execute("SELECT count(*) FROM permanent_blocks WHERE subject>=x'69' AND subject<x'6a'").fetchone()[0]
            blocked_browsers = db.execute("SELECT count(*) FROM permanent_blocks WHERE subject>=x'62' AND subject<x'63'").fetchone()[0]
        items = []
        for row, key in zip(rows, keys):
            item = dict(row)
            item["self"] = item["id"] == actor_id
            item["banned_until"] = PERMANENT if key in reasons else 0
            if key in reasons:
                item["block_reason"] = reasons[key]
            items.append(item)
        return {"items": items, "total": total, "offset": offset, "limit": limit,
                "blocked_ips": blocked_ips, "blocked_browsers": blocked_browsers}
