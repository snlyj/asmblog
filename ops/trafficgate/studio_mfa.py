"""Studio's RFC 6238 verifier. Only the gate process receives the systemd credential."""
import base64
from contextlib import closing
import hmac
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import time


STEP = 30
GUESS_WINDOW = 15 * 60
MAX_GUESSES = 5
PHONE_MAX_AGE = 90 * 86400
CODE = re.compile(r"[0-9]{6}")
PHONE_TOKEN = re.compile(r"[0-9a-f]{64}")


class StudioMFA:
    def __init__(self, key, database, clock=time.time):
        self._key = key
        self._phone_key = hmac.digest(key, b"AsmBlog Studio phone proof v1", "sha256")
        self._database = database
        self._clock = clock
        flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        fd = os.open(database, flags, 0o600)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                    or os.name == "posix" and info.st_mode & 0o077):
                raise ValueError("invalid Studio verification state file")
        finally:
            os.close(fd)
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""CREATE TABLE IF NOT EXISTS budget (
                id INTEGER PRIMARY KEY CHECK (id=1), last_step INTEGER NOT NULL,
                started INTEGER NOT NULL, failures INTEGER NOT NULL)""")
            db.execute("INSERT OR IGNORE INTO budget VALUES (1,-1,0,0)")
            db.execute("""CREATE TABLE IF NOT EXISTS phone_budgets (
                id TEXT PRIMARY KEY CHECK (id IN ('phone','enrollment')),
                started INTEGER NOT NULL, failures INTEGER NOT NULL)""")
            db.executemany("INSERT OR IGNORE INTO phone_budgets VALUES (?,0,0)", [("phone",), ("enrollment",)])
            db.execute("""CREATE TABLE IF NOT EXISTS trusted_phone (
                id INTEGER PRIMARY KEY CHECK (id=1),
                digest BLOB NOT NULL CHECK (length(digest)=32), expires INTEGER NOT NULL)""")

    def _connect(self):
        return sqlite3.connect(self._database, timeout=2)

    @classmethod
    def from_credentials(cls, directory, state_directory):
        with (Path(directory) / "studio-totp").open("rb") as f:
            secret = f.read(34)
            if not re.fullmatch(rb"[A-Z2-7]{32}\n?", secret):
                raise ValueError("invalid Studio TOTP credential")
        return cls(base64.b32decode(secret.rstrip(b"\n")), state_directory / "studio-mfa.sqlite3")

    def _code(self, step):
        digest = hmac.digest(self._key, step.to_bytes(8, "big"), "sha1")
        offset = digest[-1] & 15
        value = int.from_bytes(digest[offset:offset + 4], "big") & 0x7fffffff
        return f"{value % 1_000_000:06d}"

    def _phone_digest(self, phone_token):
        if isinstance(phone_token, str) and PHONE_TOKEN.fullmatch(phone_token):
            return hmac.digest(self._phone_key, bytes.fromhex(phone_token), "sha256")
        return None

    def _registered(self, db, phone_token, now):
        digest = self._phone_digest(phone_token)
        if digest is None:
            return False
        row = db.execute("SELECT digest, expires FROM trusted_phone WHERE id=1").fetchone()
        return row is not None and now < row[1] and hmac.compare_digest(row[0], digest)

    def phone_status(self, token):
        with closing(self._connect()) as db:
            return self._registered(db, token, int(self._clock()))

    def forget_phone(self, token):
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if not self._registered(db, token, int(self._clock())):
                return False
            db.execute("DELETE FROM trusted_phone WHERE id=1")
            return True

    def _attempt(self, db, code, now, pool):
        # The original public row also holds the replay counter shared by all three pools.
        # Pool names are selected by the verifier, never supplied by the client.
        table, slot = ("budget", 1) if pool == "public" else ("phone_budgets", pool)
        started, failures = db.execute(f"SELECT started,failures FROM {table} WHERE id=?", (slot,)).fetchone()
        if now >= started + GUESS_WINDOW:
            started, failures = now, 0
        if failures >= MAX_GUESSES:
            return 429, min(GUESS_WINDOW, started + GUESS_WINDOW - now)

        last, = db.execute("SELECT last_step FROM budget WHERE id=1").fetchone()
        step = now // STEP
        matched = [n for n in range(max(0, step - 1), step + 2)
                   if hmac.compare_digest(self._code(n), code)]
        if matched and max(matched) > last:
            db.execute("UPDATE budget SET last_step=? WHERE id=1", (max(matched),))
            db.execute(f"UPDATE {table} SET started=?, failures=0 WHERE id=?", (now, slot))
            return 204, 0
        db.execute(f"UPDATE {table} SET started=?, failures=? WHERE id=?", (started, failures + 1, slot))
        return 401, 0

    def verify(self, code, phone_token=None):
        """Return (HTTP status, retry seconds) after charging the applicable login budget."""
        if not isinstance(code, str) or not CODE.fullmatch(code):
            return 401, 0
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            now = int(self._clock())
            pool = "phone" if self._registered(db, phone_token, now) else "public"
            return self._attempt(db, code, now, pool)

    def register_phone(self, code):
        """Check a fresh code for a session-authenticated enrollment, then replace the sole phone."""
        if not isinstance(code, str) or not CODE.fullmatch(code):
            return 401, 0, None
        with closing(self._connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            now = int(self._clock())
            status, retry = self._attempt(db, code, now, "enrollment")
            if status != 204:
                return status, retry, None
            token = secrets.token_hex(32)
            db.execute("INSERT OR REPLACE INTO trusted_phone VALUES (1,?,?)",
                       (self._phone_digest(token), now + PHONE_MAX_AGE))
            return 204, 0, token
