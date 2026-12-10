import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops/health"))
import web_audit


def event(ts, path, method="GET", status=200, **request):
    row = {"ts": ts + .01, "status": status, "request": {"uri": path, "method": method, **request}}
    return (json.dumps(row) + "\n").encode()


class AuditTests(unittest.TestCase):
    def test_login_rejections_accumulate_across_sources_and_expire_without_traffic(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "asmblog-access.log"
            login = "/api/studio/login?code=private-example"
            p.write_bytes(b"".join(event(1000 + i, login, "POST", (401, 403, 429)[i % 3],
                                         remote_ip=f"192.0.2.{i + 1}") for i in range(11)))
            state, issues = web_audit.scan(p, {}, 1010)
            self.assertFalse(issues)
            with p.open("ab") as f:
                f.write(event(1011, "/api/studio/login/", "POST", 429, remote_ip="192.0.2.12"))
            state, issues = web_audit.scan(p, json.loads(json.dumps(state)), 1011)
            self.assertEqual(set(issues), {"studio_login_rejections"})
            self.assertEqual(state["events"]["studio_login"], 0)
            self.assertNotIn("private-example", json.dumps([state, issues]))
            self.assertNotIn("192.0.2.", json.dumps([state, issues]))
            state, issues = web_audit.scan(p, json.loads(json.dumps(state)), 1300)
            self.assertEqual(set(issues), {"studio_login_rejections"})
            state, issues = web_audit.scan(p, state, 1301)
            self.assertFalse(issues)

    def test_login_rejections_filter_method_route_status_and_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "asmblog-access.log"
            login = "/api/studio/login"
            negatives = [event(1000, login, "GET", 401),
                         event(1000, login + "-other", "POST", 403),
                         event(1000, "/api/post/unlock", "POST", 429),
                         event(1000, login, "POST", 302),
                         event(1000, login, "POST", 400),
                         event(1000, login, "POST", 500),
                         event(1000, login, "POST", 200),
                         event(699, login, "POST", 401),
                         event(1001, login, "POST", 401)]
            p.write_bytes(event(1000, login, "POST", 401) * 11 + b"".join(negatives))
            state, issues = web_audit.scan(p, {}, 1000)
            self.assertFalse(issues)
            self.assertEqual(state["events"]["studio_login"], 1000)
            self.assertEqual(state["buckets"], {1000: [18, 2, 1]})

    def test_legacy_cursor_preserves_all_three_counters_on_upgrade(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "asmblog-access.log"
            p.write_bytes(event(1000, "/", status=403) * 99 + event(1000, "/error", status=503) * 9)
            state, _ = web_audit.scan(p, {}, 1000)
            legacy = {key: state[key] for key in ("position", "events", "buckets", "last_gap")}
            with p.open("ab") as f:
                f.write(event(1000, "/api/studio/login", "POST", 403))
                f.write(event(1000, "/error", status=503) * 3)
            state, issues = web_audit.scan(p, json.loads(json.dumps(legacy)), 1000)
            self.assertEqual(set(issues), {"web_errors", "web_denials"})
            self.assertEqual(state["buckets"], {1000: [112, 100, 12]})
            self.assertEqual(state["login_rejections"], {1000: 1})

    def test_partial_live_line_completed_then_compressed_and_caught_up_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "asmblog-access.log"
            a = event(96, "/api/studio/login", "POST")
            b = event(102, "/api/studio/backup")
            p.write_bytes(a + b[:21])
            one, issues = web_audit.scan(p, {}, 100)
            self.assertFalse(issues)
            self.assertEqual(one["events"]["studio_login"], 96)
            self.assertEqual(one["events"]["backup_download"], 0)
            roll = p.with_name("asmblog-access-2026-12-08T04-00-00.123.log.gz")
            roll.write_bytes(gzip.compress(a + b))
            p.write_bytes(event(103, "/api/studio/gallery", "POST"))
            two, issues = web_audit.scan(p, one, 104)
            self.assertFalse(issues)
            self.assertEqual(two["events"], {"studio_login": 96, "backup_download": 102, "studio_write": 103})
            self.assertEqual(sum(v[0] for v in two["buckets"].values()), 3)
            three, _ = web_audit.scan(p, two, 105)
            self.assertEqual(two["buckets"], three["buckets"])

    def test_cursor_lost_or_truncated_signals_gap_and_recovers(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "asmblog-access.log"
            p.write_bytes(event(90, "/api/studio/login", "POST"))
            state, _ = web_audit.scan(p, {}, 90)
            p.write_bytes(event(120, "/api/studio/backup"))
            state, issues = web_audit.scan(p, state, 120)
            self.assertIn("web_audit_gap", issues)
            self.assertEqual(state["events"]["backup_download"], 120)

    def test_backlog_drains_across_polls_in_modest_chunks(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "asmblog-access.log"
            p.write_bytes(b"".join(event(i, "/") for i in range(50, 60)) + event(60, "/api/studio/backup"))
            state = {}
            with patch.object(web_audit, "MAX_TICK", 200):
                for i in range(12):
                    state, issues = web_audit.scan(p, state, 100 + i)
                    if i == 0:
                        self.assertIn("web_audit_backlog", issues)
                    if "web_audit_backlog" not in issues:
                        break
            self.assertNotIn("web_audit_gap", issues)
            self.assertEqual(state["events"]["backup_download"], 60)
            self.assertEqual(sum(v[0] for v in state["buckets"].values()), 11)


if __name__ == "__main__":
    unittest.main()
