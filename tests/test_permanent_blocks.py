"""Exercise the persistent policy with confirmed synthetic outcomes and a test clock."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops" / "trafficgate"))
from visitors import DAY, PERMANENT, RegistryError, VisitorRegistry


class PermanentBlockTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "visitors"
        self.now = 1800000000
        self.registry = self.open_registry()

    def open_registry(self, **options):
        registry = VisitorRegistry(self.path, clock=lambda: self.now, **options)
        self.addCleanup(registry.close)
        return registry

    def mark(self):
        token = self.registry.visit(None, "Firefox/127").set_cookie
        return token, self.registry.visit(token, "Firefox/127").visitor_id

    def test_scope_success_window_and_exact_ip(self):
        token, vid = self.mark()
        ip = "192.0.2.8"
        for _ in range(3):
            self.assertFalse(self.registry.record_failure(ip, token, "studio"))
        self.assertFalse(self.registry.record_failure(ip, token, "reader"))
        self.assertFalse(self.registry.clear_studio_failures(ip, token))
        for _ in range(3):
            self.assertFalse(self.registry.record_failure(ip, token, "studio"))
        self.now += 3600
        self.assertFalse(self.registry.record_failure(ip, token, "studio"))
        self.now += 3599
        for _ in range(2):
            self.assertFalse(self.registry.record_failure("::ffff:192.0.2.8", token, "studio"))
        self.assertTrue(self.registry.record_failure(ip, token, "studio"))
        self.assertTrue(self.registry.clear_studio_failures(ip, token))
        self.assertFalse(self.registry.visit(None, "", address="192.0.2.9").banned_until)
        self.assertEqual(self.registry.visit(None, "", address=ip).banned_until, PERMANENT)
        self.assertEqual(self.registry.visit(token, "", address="192.0.2.9").banned_until, PERMANENT)
        status = self.registry.list_visitors(visitor_id=vid)
        self.assertEqual((status["blocked_ips"], status["blocked_browsers"]), (1, 1))
        self.assertEqual(status["items"][0]["block_reason"], "studio")

    def test_verified_browser_moves_and_block_does_not_propagate(self):
        token, _ = self.mark()
        for n in range(1, 4):
            self.assertFalse(self.registry.record_failure(f"2001:db8::{n}", token, "reader"))
        self.assertTrue(self.registry.record_failure("2001:db8::5", token, "reader"))
        self.assertEqual(self.registry.visit(None, "", address="2001:0DB8:0:0:0:0:0:5").banned_until, PERMANENT)
        self.assertFalse(self.registry.visit(None, "", address="2001:db8::1").banned_until)
        another, _ = self.mark()
        self.assertTrue(self.registry.record_failure("2001:db8::5", another, "reader"))
        self.assertFalse(self.registry.visit(another, "", address="2001:db8::6").banned_until)
        self.assertTrue(self.registry.record_failure("2001:db8::7", token, "studio"))
        self.assertFalse(self.registry.visit(None, "", address="2001:db8::7").banned_until)

    def test_reopen_and_keep_minimal_block_after_private_profile_expiry(self):
        token, vid = self.mark()
        for _ in range(3):
            self.assertFalse(self.registry.record_failure("198.51.100.95", token, "studio"))
        reg = self.open_registry()
        self.assertTrue(reg.record_failure("198.51.100.95", token, "studio"))
        self.now += 365 * DAY
        reg.maintenance()
        self.assertEqual(reg.list_visitors(visitor_id=vid)["items"], [])
        self.assertIsNone(reg.cookie_id(token))
        self.assertEqual(reg.visit(token, "", address="203.0.113.4").banned_until, PERMANENT)
        self.assertEqual(reg.visit(None, "", address="198.51.100.95").banned_until, PERMANENT)
        with closing(sqlite3.connect(self.path / "visitors.sqlite3")) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM visitors").fetchone(), (0,))
            self.assertEqual(db.execute("SELECT count(*) FROM password_failures").fetchone(), (0,))
            self.assertEqual(db.execute("SELECT count(*) FROM permanent_blocks").fetchone(), (2,))
        raw = (self.path / "visitors.sqlite3").read_bytes()
        for value in (b"198.51.100.95", token.encode(), vid.encode()):
            self.assertNotIn(value, raw)

    def test_bounded_pending_rows_and_loopback_exclusion(self):
        reg = self.open_registry(max_pending=1)
        token, _ = self.mark()
        for _ in range(8):
            self.assertFalse(reg.record_failure("::ffff:127.0.0.1", token, "studio"))
        self.assertFalse(reg.record_failure("192.0.2.42", None, "studio"))
        with self.assertRaises(RegistryError):
            reg.record_failure("192.0.2.43", None, "studio")
        for _ in range(2):
            self.assertFalse(reg.record_failure("192.0.2.42", token, "studio"))
        self.assertTrue(reg.record_failure("192.0.2.42", token, "studio"))
        # Both independent identifiers are retained even if the partial-failure
        # table was full when the browser was first seen.
        self.assertEqual(reg.visit(token, "", address="192.0.2.43").banned_until, PERMANENT)
        self.assertFalse(reg.record_failure("192.0.2.43", None, "studio"))

    def test_only_live_legacy_browser_bans_migrate(self):
        active, va = self.mark()
        elapsed, ve = self.mark()
        with closing(sqlite3.connect(self.path / "visitors.sqlite3")) as db, db:
            db.execute("UPDATE visitors SET banned_until=? WHERE id=?", (self.now+1, va))
            db.execute("UPDATE visitors SET banned_until=? WHERE id=?", (self.now, ve))
            db.execute("PRAGMA user_version=0")
        reg = self.open_registry()
        self.now += DAY
        self.assertEqual(reg.visit(active, "", address="192.0.2.1").banned_until, PERMANENT)
        self.assertFalse(reg.visit(elapsed, "", address="192.0.2.1").banned_until)
        status = reg.list_visitors(visitor_id=va)
        self.assertEqual((status["blocked_browsers"], status["blocked_ips"]), (1, 0))
        self.assertEqual(status["items"][0]["block_reason"], "migrated")

    def test_unsigned_mark_never_identifies_another_browser(self):
        token, _ = self.mark()
        forged = token[:-1] + ("1" if token[-1] == "0" else "0")
        for _ in range(4):
            self.registry.record_failure("192.0.2.1", forged, "reader")
        self.assertFalse(self.registry.visit(token, "", address="192.0.2.2").banned_until)
        self.assertEqual(self.registry.list_visitors()["blocked_browsers"], 0)

    def test_concurrent_writers_commit_once(self):
        second = self.open_registry()
        token, _ = self.mark()
        def event(n):
            return (self.registry if n % 2 else second).record_failure("203.0.113.8", token, "reader")
        with ThreadPoolExecutor(max_workers=5) as workers:
            outcomes = list(workers.map(event, range(12)))
        self.assertEqual(outcomes.count(False), 3)
        self.assertEqual(self.registry.list_visitors()["blocked_ips"], 1)


if __name__ == "__main__":
    unittest.main()
