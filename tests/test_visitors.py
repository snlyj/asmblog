"""Exercise browser registration, privacy, retention, and individual bans."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops" / "trafficgate"))
from visitors import COOKIE_MAX_AGE, DAY, FAILURE_LIMIT, UPDATE_INTERVAL, RegistryError, Visit, VisitorRegistry


class VisitorTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name) / "private"
        self.now = 1800000000
        self.registry = self.open_registry()

    def open_registry(self, max_rows=10):
        reg = VisitorRegistry(self.directory, clock=lambda: self.now, max_rows=max_rows)
        self.addCleanup(reg.close)
        return reg

    def register(self, ua=""):
        token = self.registry.visit("", ua).set_cookie
        return token, self.registry.visit(token, ua).visitor_id

    def test_no_rows_without_cookie_roundtrip(self):
        self.assertEqual(self.registry.visit(None, "", create=False), Visit(None, None))
        for _ in range(30):
            self.assertIsNone(self.registry.visit("", "Unknown").visitor_id)
        issued = self.registry.visit("", "").set_cookie
        forged = issued[:-1] + ("0" if issued[-1] != "0" else "1")
        self.assertIsNone(self.registry.cookie_id(forged))
        self.assertIsNone(self.registry.cookie_id("x" * 500))
        self.assertEqual(self.registry.visit(forged, "", create=False), Visit(None, None))
        self.assertEqual(self.registry.list_visitors()["total"], 0)
        confirmed = self.registry.visit(issued, "Firefox/127", create=False)
        self.assertEqual(confirmed, Visit(self.registry.cookie_id(issued), None))
        self.assertEqual(self.registry.list_visitors()["total"], 1)

    def test_coarse_fields_only_refresh_after_interval(self):
        ua = "Mozilla/5.0 (Linux; Android 13; VeryPrivatePhoneModel) Chrome/130.4.5.6 Mobile Safari/537.36"
        token, vid = self.register(ua)
        before = self.registry.list_visitors(visitor_id=vid, actor_id=vid)["items"][0]
        self.assertEqual((before["browser"], before["os"], before["device"], before["self"]),
                         ("Chrome 130", "Android", "Phone", True))
        self.assertEqual(set(before), {"id", "browser", "os", "device", "first_seen", "last_seen", "banned_until", "self"})
        self.now += UPDATE_INTERVAL - 1
        self.registry.visit(token, "Firefox/126.0")
        self.assertEqual(self.registry.list_visitors()["items"][0]["last_seen"], before["last_seen"])
        self.now += 1
        self.registry.visit(token, "Firefox/126.0", create=False)
        self.assertEqual(self.registry.list_visitors()["items"][0]["last_seen"], before["last_seen"])
        self.registry.visit(token, "Firefox/126.0")
        self.assertEqual(self.registry.list_visitors()["items"][0]["browser"], "Firefox 126")
        for path in self.directory.iterdir():
            contents = path.read_bytes()
            self.assertNotIn(b"VeryPrivatePhoneModel", contents)
            self.assertNotIn(token.encode(), contents)

    def test_ban_immediate_persistent_and_isolated(self):
        at, _ = self.register()
        vt, _ = self.register()
        for _ in range(FAILURE_LIMIT):
            self.registry.record_failure("192.0.2.9", vt, "reader")
        other = self.open_registry()
        self.assertEqual(other.visit(vt, "", create=False).banned_until, -1)
        self.assertEqual(other.visit(at, "").banned_until, 0)
        self.assertEqual(other.visit("", "", address="192.0.2.9").banned_until, -1)
        self.assertEqual(other.visit("", "", address="192.0.2.10").banned_until, 0)

    def test_expiry_rotation_and_idle_cleanup(self):
        t1, v1 = self.register()
        t2, v2 = self.register()
        self.now += DAY * 20
        renewed = self.registry.visit(t2, "").set_cookie
        self.assertTrue(renewed and renewed != t2)
        self.assertEqual(self.registry.cookie_id(renewed), v2)
        self.now += DAY * 10
        self.assertIsNone(self.registry.cookie_id(t1))
        self.registry.maintenance()
        self.assertEqual(self.registry.list_visitors(visitor_id=v1)["total"], 0)
        self.assertEqual(self.registry.list_visitors(visitor_id=v2)["total"], 1)
        with closing(sqlite3.connect(self.directory / "visitors.sqlite3")) as db:
            self.assertEqual(db.execute("SELECT id FROM visitors").fetchall(), [(v2,)])

    def test_capacity_preserves_live_bans_and_paginated_ids(self):
        self.registry = self.open_registry(max_rows=3)
        self.register()
        self.now += 1
        target_token, target = self.register()
        self.now += 1
        self.register()
        for _ in range(FAILURE_LIMIT):
            self.registry.record_failure("198.51.100.5", target_token, "studio")
        self.now += UPDATE_INTERVAL
        # Another browser can manage this target; the test never needs an IP.
        _, newest = self.register()
        first = self.registry.list_visitors(offset=0, limit=2)
        second = self.registry.list_visitors(offset=2, limit=2)
        self.assertEqual(first["total"], 3)
        ids = [r["id"] for r in first["items"] + second["items"]]
        self.assertEqual(len(set(ids)), 3)
        self.assertTrue(target in ids and newest in ids)
        self.assertEqual(self.registry.visit(target_token, "", create=False).banned_until, -1)
        with self.assertRaises(ValueError):
            self.registry.list_visitors(limit=500)

    def test_concurrent_confirmations_share_one_record(self):
        issued = self.registry.visit("", "").set_cookie
        with ThreadPoolExecutor(max_workers=8) as workers:
            visits = list(workers.map(lambda _: self.registry.visit(issued, ""), range(40)))
        self.assertEqual(len({v.visitor_id for v in visits}), 1)
        self.assertEqual(self.registry.list_visitors()["total"], 1)

    def test_active_ban_survives_idle_retention_and_closed_database_fails_closed(self):
        token, target = self.register()
        self.now += 28 * DAY
        for _ in range(FAILURE_LIMIT):
            self.registry.record_failure("192.0.2.22", token, "reader")
        renewed = self.registry.visit(token, "").set_cookie
        self.now += 3 * DAY
        self.registry.maintenance()
        self.assertEqual(self.registry.visit(renewed, "", create=False).banned_until, -1)
        self.assertEqual(self.registry.list_visitors(visitor_id=target)["total"], 0)
        self.registry.close()
        with self.assertRaises(RegistryError):
            self.registry.visit(renewed, "", create=False)


if __name__ == "__main__":
    unittest.main()
