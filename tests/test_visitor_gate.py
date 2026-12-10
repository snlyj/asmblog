"""Exercise visitor registration and verified password-result events in a temporary registry."""
import ipaddress
import json
from contextlib import closing
from html.parser import HTMLParser
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops" / "trafficgate"))
import gate
from visitors import COOKIE_NAME, VisitorRegistry


class TokenField(HTMLParser):
    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if tag == "input" and data.get("name") == "token":
            self.token = data["value"]


class VisitorGateTest(unittest.TestCase):
    origin = "https://blog.example"
    credential = "ad" * 32

    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        registry = VisitorRegistry(Path(directory))
        self.addCleanup(registry.close)
        networks = Mock()
        networks.hosting.return_value = False
        self.server = gate.Server(("127.0.0.1", 0), gate.Gate(networks, self.origin, registry, self.credential))
        worker = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": .01})
        worker.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(self.server.shutdown)

    def send(self, path, *, method="GET", cookie="", fields=None, data=None):
        headers = {"User-Agent": "Mozilla/5.0 Firefox/120.0", "Cookie": cookie,
                   "X-AsmBlog-Client-IP": "192.0.2.97", **(fields or {})}
        with closing(HTTPConnection(*self.server.server_address, timeout=3)) as client:
            client.request(method, path, headers=headers, body=data)
            response = client.getresponse()
            return response.status, response.headers, response.read()

    def check(self, uri, cookie="", address="192.0.2.97"):
        return self.send("/internal/check", cookie=cookie,
                         fields={"X-Forwarded-Method": "GET", "X-Forwarded-Uri": uri,
                                 "X-AsmBlog-Client-IP": address})

    def mark(self):
        status, headers, _ = self.check("/")
        self.assertEqual(status, 204)
        self.assertIsNone(headers["Set-Cookie"])
        mark = SimpleCookie(headers["X-AsmBlog-Visitor-Set"])[COOKIE_NAME]
        self.assertTrue(mark["secure"] and mark["httponly"])
        self.assertEqual((mark["path"], mark["samesite"], mark["max-age"]), ("/", "Lax", "2592000"))
        return COOKIE_NAME + "=" + mark.value

    def test_permanent_source_and_browser_moderation(self):
        self.assertIsNone(self.check("/uploads/preview.png")[1]["X-AsmBlog-Visitor-Set"])
        owner, visitor = self.mark(), self.mark()
        self.assertEqual(self.check("/static/avatar.webp", visitor)[0], 204)
        admin = {"X-AsmBlog-Visitors-Admin": self.credential, "X-AsmBlog-Client-IP": "192.0.2.13"}
        status, headers, body = self.send("/internal/visitors/list?offset=0", cookie=owner, fields=admin)
        self.assertIn("no-store", headers["Cache-Control"])
        listing = json.loads(body)
        self.assertEqual((status, listing["total"]), (200, 2))
        other = next(r for r in listing["items"] if not r["self"])
        for action in ("ban", "unban"):
            self.assertEqual(self.send("/internal/visitors/" + action, method="POST", cookie=owner,
                                       fields=admin, data=json.dumps({"id": other["id"]}))[0], 404)
        registry = self.server.gate.registry
        target = ipaddress.ip_address("192.0.2.97")
        mark = SimpleCookie(visitor)[COOKIE_NAME].value
        for _ in range(3):
            self.assertFalse(registry.record_failure(target, mark, "studio"))
        fields = {"X-AsmBlog-Visitors-Admin": self.credential, "X-AsmBlog-Password-Scope": "studio"}
        self.assertEqual(self.send("/internal/password-success", fields=fields, cookie=visitor)[0], 204)
        for _ in range(3):
            self.assertFalse(registry.record_failure(target, mark, "studio"))
        self.assertEqual(self.check("/", visitor)[0], 204)
        status, headers, body = self.send("/internal/password-failure", fields=fields, cookie=visitor)
        self.assertEqual(status, 403)
        self.assertIn("永久封禁", json.loads(body)["error"])
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertIsNone(headers["Retry-After"])
        self.assertEqual(self.send("/internal/password-success", fields=fields, cookie=visitor)[0], 403)
        self.assertEqual(self.check("/uploads/demo.jpg")[0], 403)
        for response in (self.check("/", visitor, "192.0.2.98"), self.check("/uploads/demo.jpg", visitor),
                         self.send("/__verify/", cookie=visitor), self.send("/__verify/check", method="POST", cookie=visitor)):
            self.assertEqual(response[0], 403)
            self.assertEqual(json.loads(response[2])["id"], other["id"])
        self.assertEqual(self.check("/", owner, "192.0.2.13")[0], 204)
        _, _, body = self.send("/internal/visitors/list?id=" + other["id"], fields=admin, cookie=owner)
        self.assertEqual(json.loads(body)["items"][0]["banned_until"], -1)

    def test_password_events_accept_only_authenticated_bodyless_outcomes(self):
        registry = self.server.gate.registry
        fields = {"X-AsmBlog-Visitors-Admin": self.credential, "X-AsmBlog-Password-Scope": "reader"}
        with patch.object(registry, "record_failure", wraps=registry.record_failure) as record:
            self.assertEqual(self.send("/internal/password-failure", fields={"X-AsmBlog-Password-Scope": "studio"})[0], 404)
            self.assertEqual(self.send("/internal/password-failure", method="POST", fields=fields)[0], 405)
            self.assertEqual(self.send("/internal/password-failure", fields=fields, data=b"body")[0], 400)
            self.assertEqual(self.send("/internal/password-failure?extra=1", fields=fields)[0], 400)
            self.assertEqual(self.send("/internal/password-success", fields=fields)[0], 400)
            for address in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
                self.assertEqual(self.send("/internal/password-failure", fields={**fields, "X-AsmBlog-Client-IP": address})[0], 204)
            record.assert_not_called()
            self.assertEqual(self.send("/internal/password-failure", fields=fields)[0], 204)
            record.assert_called_once_with(ipaddress.ip_address("192.0.2.97"), None, "reader")
        with patch.object(registry, "record_failure", side_effect=gate.RegistryError):
            self.assertEqual(self.send("/internal/password-failure", fields=fields)[0], 503)

    def test_only_authorized_management_and_independent_challenge_cookies(self):
        for key in ("", "1", "12" * 32):
            status, _, _ = self.send("/internal/visitors/list", fields={"X-AsmBlog-Visitors-Admin": key})
            self.assertEqual(status, 404)
        with patch("challenge.secrets.randbelow", return_value=123456):
            status, headers, body = self.send("/__verify/?next=/")
        self.assertEqual(status, 200)
        self.assertIn(COOKIE_NAME, SimpleCookie(headers["Set-Cookie"]))
        form = TokenField()
        form.feed(body.decode("utf-8"))
        status, headers, _ = self.send("/__verify/check", method="POST",
                                       fields={"Origin": self.origin, "Content-Type": "application/x-www-form-urlencoded"},
                                       data=urlencode({"token": form.token, "answer": "123456", "next": "/"}))
        self.assertEqual(status, 303)
        names = {name for field in headers.get_all("Set-Cookie") for name in SimpleCookie(field)}
        self.assertEqual(names, {gate.COOKIE, COOKIE_NAME})


if __name__ == "__main__":
    unittest.main()
