from contextlib import closing
import io
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "ops/health"), str(ROOT / "ops/trafficgate")]
import ban_recovery
from visitors import FAILURE_LIMIT, VisitorRegistry


class BanBackupTests(unittest.TestCase):
    def test_minimal_restore_preserves_ip_cookie_and_permanent_ssh_only(self):
        import ipaddress
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            live = root / "live"
            registry = VisitorRegistry(directory=live)
            network = ipaddress.ip_address("192.0.2.53")
            mark = registry.visit(None, "test").set_cookie
            registry.visit(mark, "test")
            for _ in range(FAILURE_LIMIT):
                registry.record_failure(network, mark, "studio")
            registry.close()
            ssh = root / "fail2ban.db"
            with closing(sqlite3.connect(ssh)) as db, db:
                db.execute("CREATE TABLE bips(ip TEXT, jail TEXT, bantime INTEGER)")
                db.executemany("INSERT INTO bips VALUES (?,?,?)", [
                    ("192.0.2.10", "sshd", -1), ("192.0.2.11", "sshd", 30),
                    ("192.0.2.12", "other", -1)])
            out = io.StringIO()
            ban_recovery.export(live / "visitors.sqlite3", ssh, out)
            out.seek(0)
            restored = root / "restored"
            self.assertEqual(ban_recovery.restore(out, restored), (2, 1))
            self.assertEqual((restored / "sshd-permanent.txt").read_text().splitlines(), ["192.0.2.10"])
            r = VisitorRegistry(directory=restored)
            try:
                self.assertEqual(r.visit(None, "test", address=network).banned_until, -1)
                self.assertEqual(r.visit(mark, "test", address=ipaddress.ip_address("192.0.2.54")).banned_until, -1)
                self.assertEqual(r._db.execute("SELECT count(*) FROM visitors").fetchone()[0], 0)
                self.assertEqual(r._db.execute("SELECT count(*) FROM password_failures").fetchone()[0], 0)
            finally:
                r.close()
            with self.assertRaises(ValueError):
                ban_recovery.restore(io.StringIO(out.getvalue()), restored)
            aborted = root / "partial"
            with self.assertRaises(ValueError):
                ban_recovery.restore(io.StringIO(out.getvalue().splitlines(keepends=True)[0]), aborted)
            self.assertFalse(aborted.exists())


if __name__ == "__main__":
    unittest.main()
