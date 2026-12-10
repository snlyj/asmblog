"""Exercise the real visitor-gate HTTP handler on loopback with synthetic client addresses."""
from contextlib import closing, redirect_stderr
from html.parser import HTMLParser
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from io import BytesIO, StringIO
from pathlib import Path
import ipaddress
import json
import sys
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlencode, urlsplit
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops" / "trafficgate"))
import gate


HOSTING4 = "198.51.100.7"
HOSTING6 = "2001:db8:aa00::1"
HOME4 = "192.0.2.8"
HOME6 = "2001:db8:bb00::1"
ORIGIN = "https://blog.example"
AGENT = "Example mobile browser"


class VerificationForm(HTMLParser):
    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "form":
            self.action = values["action"]
            self.method = values["method"].upper()
        elif tag == "input" and values.get("name") == "token":
            self.token = values["value"]
        elif tag in ("img", "audio"):
            setattr(self, tag, values["src"])


class ChallengeIssueBudgetTest(unittest.TestCase):
    def setUp(self):
        self.clock = self.enterContext(patch.object(gate.time, "monotonic", return_value=1000))
        networks = Mock()
        networks.hosting.return_value = False
        self.gate = gate.Gate(networks, ORIGIN)
        self.first = ipaddress.ip_address(HOSTING4)
        self.second = ipaddress.ip_address(HOSTING6)

    def test_issuance_limit_preserves_existing_challenges_and_normal_checks(self):
        budget = self.gate.form_issues
        store = self.gate.challenges
        self.assertLessEqual(budget.capacity + budget.rate * store.ttl, store.limit)
        budget.tokens = 1
        handler = object.__new__(gate.Handler)
        handler.server = SimpleNamespace(gate=self.gate)
        handler.reply = Mock()
        with patch("challenge.secrets.randbelow", return_value=123456):
            handler.form(self.first, "first", "/gallery/")
        status, body, _ = handler.reply.call_args.args
        self.assertEqual(status, 200)
        form = VerificationForm()
        form.feed(body.decode("utf-8"))

        handler.form(self.second, "second", "/")
        self.assertEqual(handler.reply.call_args.args[0], 429)
        self.assertIn("Retry-After", handler.reply.call_args.kwargs)
        self.assertNotIn(self.second.packed, self.gate.states)
        self.assertTrue(self.gate.challenge_budget(self.first, "media"))
        self.assertTrue(store.image(form.token, "first"))
        self.assertTrue(self.gate.challenge_budget(self.first, "media"))
        self.assertTrue(store.audio(form.token, "first"))
        self.assertTrue(self.gate.challenge_budget(self.first, "submits"))
        self.assertEqual(store.verify(form.token, "first", "123456"), "/gallery/")
        self.assertEqual(self.gate.check(self.second, "GET", "/", "", "second"), 204)

        self.clock.return_value += 1
        handler.form(self.second, "second", "/")
        self.assertEqual(handler.reply.call_args.args[0], 200)

    def test_per_address_denial_keeps_the_shared_budget_for_other_visitors(self):
        self.gate.form_issues.tokens = 1
        self.gate.visitor(self.first.packed, self.clock.return_value).forms.tokens = 0
        self.assertFalse(self.gate.challenge_budget(self.first, "forms"))
        self.assertTrue(self.gate.challenge_budget(self.second, "forms"))


class TrafficGateTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "networks.txt"
        self.path.write_text("198.51.100.0/27\n2001:db8:aa00::/48\n", encoding="ascii")
        self.gate = gate.Gate(gate.Networks(self.path), ORIGIN)
        self.server = gate.Server(("127.0.0.1", 0), self.gate)
        worker = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .01})
        worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)

    def request(self, path, *, address=HOSTING4, headers=None, method="GET", body=None):
        fields = {"X-AsmBlog-Client-IP": address, "User-Agent": AGENT, **(headers or {})}
        with closing(HTTPConnection(*self.server.server_address, timeout=4)) as client:
            client.request(method, path, body=body, headers=fields)
            response = client.getresponse()
            return response.status, response.headers, response.read()

    def check(self, address, path="/gallery/", *, method="GET", headers=None):
        return self.request("/internal/check", address=address, headers={
            "X-Forwarded-Method": method, "X-Forwarded-Uri": path,
            "Accept": "application/json", **(headers or {}),
        })

    def test_availability_is_bodyless_and_uses_the_local_signal(self):
        path = self.path.parent / "signal.json"
        now = 1900000000
        with patch.object(gate, "SIGNAL_PATH", path), patch.object(gate.time, "time", return_value=now):
            for contents, expected in (
                    (None, 503), (b"{", 503), (b" " * 513, 503), (b"[]", 503),
                    ({"checked_at": now, "alarm_until": False}, 503),
                    ({"checked_at": now + 1, "alarm_until": 0}, 503),
                    ({"checked_at": now - 361, "alarm_until": 0}, 503),
                    ({"checked_at": now, "alarm_until": now + 1}, 503),
                    ({"checked_at": now - 360, "alarm_until": now}, 204)):
                if contents is not None:
                    path.write_bytes(contents if isinstance(contents, bytes) else json.dumps(contents).encode())
                for method in ("HEAD", "GET"):
                    status, headers, body = self.request("/internal/availability", address="",
                                                         method=method)
                    self.assertEqual((status, body), (expected, b""))
                    self.assertIn("no-store", headers["Cache-Control"])
            self.assertEqual(self.request("/internal/availability", method="POST")[0], 405)
            # The normal authorization route uses the visitor rules even for this URI.
            self.assertEqual(self.check(HOSTING4, "/internal/availability")[0], 403)

    def form(self, path):
        with patch("challenge.secrets.randbelow", return_value=123456):
            status, headers, body = self.request(path)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get_content_type(), "text/html")
        self.assertIn("no-store", headers["Cache-Control"])
        form = VerificationForm()
        form.feed(body.decode("utf-8"))
        self.assertEqual(form.method, "POST")
        return form

    def submit(self, form, *, origin=ORIGIN):
        return self.request(form.action, method=form.method, body=urlencode({
            "token": form.token, "answer": "123456",
        }), headers={"Origin": origin, "Content-Type": "application/x-www-form-urlencoded"})

    def test_home_visitors_and_hosting_networks_on_both_stacks(self):
        for address in (HOME4, HOME6):
            with self.subTest(address=address):
                self.assertEqual(self.check(address)[0], 204)
        for address in (HOSTING4, HOSTING6, "::ffff:" + HOSTING4):
            with self.subTest(address=address):
                status, headers, body = self.check(address, "/uploads/photo.jpg")
                self.assertEqual(status, 403)
                self.assertEqual(json.loads(body)["error"], "human_verification_required")
                self.assertIn("no-store", headers["Cache-Control"])
                status, headers, _ = self.check(address, headers={"Accept": "text/html"})
                self.assertEqual(status, 303)
                self.assertTrue(headers["Location"].startswith("/__verify/"))

    def test_rate_risk_applies_to_one_address_and_includes_static_files(self):
        # Leave one token in the fixture browser's navigation budget. Two normal
        # navigations can then exercise the threshold without generating traffic.
        with self.gate.lock:
            visitor = self.gate.visitor(ipaddress.ip_address(HOME4).packed, gate.time.monotonic())
            visitor.pages.tokens = 1
            visitor.pages.rate = 0
        self.assertEqual(self.check(HOME4)[0], 204)
        self.assertEqual(self.check(HOME4)[0], 403)
        self.assertEqual(self.check(HOME4, "/static/theme.css")[0], 403)
        self.assertEqual(self.check(HOME6)[0], 204)

    def test_cidr_refresh_preserves_previous_snapshot_then_loads_valid_replacement(self):
        self.path.write_text("198.51.100.0/27\n", encoding="ascii")
        self.gate.networks.check_after = 0
        with redirect_stderr(StringIO()):
            self.assertEqual(self.check(HOSTING6)[0], 403)
        self.assertEqual(self.check(HOME6)[0], 204)
        self.path.write_text("192.0.2.0/24\n2001:db8:bb00::/48\n", encoding="ascii")
        self.gate.networks.check_after = 0
        self.assertEqual(self.check(HOME6)[0], 403)
        self.assertEqual(self.check(HOME4)[0], 403)
        self.assertEqual(self.check(HOSTING4)[0], 204)

    def test_form_media_and_clearance_return_to_the_original_page(self):
        target = "/gallery/?album=summer%20lights&view=original"
        status, headers, _ = self.check(HOSTING4, target, headers={"Sec-Fetch-Mode": "navigate"})
        self.assertEqual(status, 303)
        self.assertEqual(parse_qs(urlsplit(headers["Location"]).query)["next"], [target])
        form = self.form(headers["Location"])
        status, headers, data = self.request(form.img)
        self.assertEqual((status, headers.get_content_type()), (200, "image/png"))
        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(self.request(form.img, address=HOSTING6)[0], 404)
        status, headers, data = self.request(form.audio)
        self.assertEqual((status, headers.get_content_type()), (200, "audio/wav"))
        with wave.open(BytesIO(data), "rb") as audio:
            self.assertGreater(audio.getnframes(), audio.getframerate())

        status, headers, _ = self.submit(form)
        self.assertEqual(status, 303)
        self.assertEqual(headers["Location"], target)
        cookie = SimpleCookie(headers["Set-Cookie"])[gate.COOKIE]
        self.assertTrue(cookie["secure"] and cookie["httponly"])
        self.assertEqual((cookie["path"], cookie["samesite"]), ("/", "Lax"))
        self.assertGreater(int(cookie["max-age"]), 0)
        clearance = {"Cookie": f"{gate.COOKIE}={cookie.value}"}
        self.assertEqual(self.check(HOSTING4, target, headers=clearance)[0], 204)
        self.assertEqual(self.check(HOSTING6, target, headers=clearance)[0], 403)
        self.assertEqual(self.check(HOSTING4, target, headers={**clearance, "User-Agent": "Another browser"})[0], 403)
        self.assertEqual(self.request(form.img)[0], 404)
        self.assertIsNone(self.submit(form)[1]["Set-Cookie"])

    def test_return_targets_remain_local_and_writes_are_not_replayed(self):
        for destination in ("https://elsewhere.example/article", "/__verify/"):
            with self.subTest(destination=destination):
                form = self.form("/__verify/?" + urlencode({"next": destination}))
                self.assertEqual(self.submit(form, origin="https://elsewhere.example")[0], 403)
                status, headers, _ = self.submit(form)
                self.assertEqual((status, headers["Location"]), (303, "/"))
        status, _, body = self.check(HOSTING4, "/api/studio/save", method="POST", headers={"Accept": "text/html"})
        self.assertEqual(status, 403)
        self.assertEqual(parse_qs(urlsplit(json.loads(body)["verify"]).query)["next"], ["/"])


if __name__ == "__main__":
    unittest.main()
