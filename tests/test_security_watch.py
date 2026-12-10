import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops" / "health"))
import security


class SecurityWatchTests(unittest.TestCase):
    def test_short_incident_holds_external_signal_without_exporting_details(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            now = 100000
            state, signal, health = (base / n for n in ("status", "signal", "health"))
            domain = base / "domain-status"
            with patch.multiple(security, STATE=state, SIGNAL=signal, HEALTH=health, DOMAIN_STATUS=domain), \
                 patch.object(security, "ban_backup_issue", return_value=None), patch.object(security, "ssh_checks"), patch.object(security, "web_checks"), \
                 patch.object(security.integrity, "valid", return_value=True), \
                 patch.object(security, "ssh_guard_ready", return_value=True) as guard, \
                 patch("builtins.print"), patch("time.time") as clock:
                for offset, issues, dns, expected in [(0, {}, {}, 0), (60, {"backup": "private detail"}, {}, now + 1260),
                                                       (120, {}, {"domain_dns": "private resolver details"}, now + 1320),
                                                       (180, {}, {}, now + 1320), (1400, {}, {}, 0)]:
                    clock.return_value = now + offset
                    health.write_text(json.dumps({"checked_at": now + offset, "issues": issues}))
                    domain.write_text(json.dumps({"checked_at": now + offset, "issues": dns}))
                    security.main()
                    self.assertEqual(json.loads(signal.read_text()),
                                     {"checked_at": now + offset, "alarm_until": expected})
                    self.assertEqual(json.loads(state.read_text())["issues"],
                                     {**issues, **{key: security.DOMAIN_ISSUES[key] for key in dns}})
                guard.return_value = False
                security.main()
                self.assertEqual(set(json.loads(state.read_text())["issues"]), {"ssh_guard"})
                self.assertEqual(json.loads(signal.read_text()),
                                 {"checked_at": now + 1400, "alarm_until": now + 2600})

    def test_ssh_guard_reads_the_loaded_action_before_any_bans(self):
        command = ["/usr/bin/fail2ban-client", "get", "sshd", "action", "nftables-multiport", "actionban"]
        for output, expected in [(b"nft add element ...\n", True), (b"", False), (b"  \n", False)]:
            result = subprocess.CompletedProcess(command, 0, output)
            with self.subTest(output=output), patch.object(subprocess, "run", return_value=result) as run:
                self.assertEqual(security.ssh_guard_ready(), expected)
                run.assert_called_once_with(command, timeout=4, check=True,
                                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def test_ssh_guard_reports_missing_action_or_unavailable_daemon(self):
        for error in (subprocess.CalledProcessError(255, []), subprocess.TimeoutExpired([], 4), FileNotFoundError()):
            with self.subTest(error=error), patch.object(subprocess, "run", side_effect=error):
                self.assertFalse(security.ssh_guard_ready())

    def test_missing_malformed_or_stale_dns_report_raises_probe_alarm(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "dns"
            now = 100000
            expected = {"domain_dns_probe": security.DOMAIN_ISSUES["domain_dns_probe"]}
            with patch.object(security, "DOMAIN_STATUS", path):
                self.assertEqual(security.domain_issues(now), expected)
                for report in ([], {"issues": {}}, {"checked_at": now - 721, "issues": {}},
                               {"checked_at": now + 1, "issues": {}}, {"checked_at": now, "issues": []},
                               {"checked_at": now, "issues": {"unrecognized": "untrusted"}},
                               {"checked_at": now, "issues": {"domain_dns": []}}):
                    with self.subTest(report=report):
                        path.write_text(json.dumps(report))
                        self.assertEqual(security.domain_issues(now), expected)

    def test_no_matching_ssh_logs_is_healthy(self):
        with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 1, b"", b"")) as run:
            self.assertEqual(list(security.journal("pattern", 1, 12)), [])
            command = run.call_args.args[0]
            units = [value for option, value in zip(command, command[1:]) if option == "-u"]
            self.assertCountEqual(units, ["ssh.service", "asmblog-phone-ssh.service"])
        with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 1, b"", b"cannot read")):
            with self.assertRaises(subprocess.CalledProcessError):
                list(security.journal("pattern", 1, 12))

    def test_known_and_new_ssh_sources(self):
        with tempfile.TemporaryDirectory() as temp:
            trusted = Path(temp) / "trusted"
            trusted.write_text("192.0.2.1\n")
            accepted = [(10, "Accepted password for root from 192.0.2.1 port 1234 ssh2"),
                        (20, "Accepted publickey for root from 192.0.2.2 port 4567 ssh2")]
            events = dict.fromkeys(security.EVENTS, 0)
            issues = {}
            with patch.object(security, "TRUSTED", trusted), patch.object(security, "journal", side_effect=[accepted, [(15, "")] * 12]):
                security.ssh_checks(30, 0, events, issues)
            self.assertEqual(events["new_admin_login"], 20)
            self.assertIn("ssh_failures", issues)

    def test_web_events_require_successful_action(self):
        with tempfile.TemporaryDirectory() as temp:
            access = Path(temp) / "access"
            samples = [(100, 200, "POST", "/api/studio/login"), (101, 401, "GET", "/api/studio/backup"),
                       (102, 200, "HEAD", "/api/studio/backup"), (103, 200, "GET", "/api/studio/backup")]
            samples.extend([(104, 503, "GET", "")] * 12)
            access.write_text("\n".join(json.dumps({"ts": t, "status": s, "request": {"method": m, "uri": u}})
                                        for t, s, m, u in samples) + "\n")
            events = dict.fromkeys(security.EVENTS, 0)
            issues = {}
            with patch.multiple(security, ACCESS=access, STATE=Path(temp) / "status"):
                security.web_checks(105, 1, events, issues)
            self.assertEqual(events, {"studio_login": 100, "backup_download": 103, "new_admin_login": 0, "studio_write": 0})
            self.assertNotIn("web_errors", issues)


if __name__ == "__main__":
    unittest.main()
