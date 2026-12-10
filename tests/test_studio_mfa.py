"""RFC 6238 and isolated Caddy regressions; all credentials and responses are public test data."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ops/trafficgate"))
import gate
from studio_mfa import GUESS_WINDOW, MAX_GUESSES, StudioMFA
from visitors import VisitorRegistry

TEST_KEY = b"12345678901234567890"  # RFC 6238 Appendix B, SHA-1
SESSION = "asmblog_studio=" + "a" * 64


class StudioMFATest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.clock = Mock(return_value=59)
        self.path = self.root / "state.sqlite3"
        self.mfa = StudioMFA(TEST_KEY, self.path, self.clock)

    def test_rfc_vector_and_durable_one_time_use(self):
        self.assertEqual(self.mfa.verify("287082"), (204, 0))
        reopened = StudioMFA(TEST_KEY, self.path, self.clock)
        self.clock.return_value = 60
        self.assertEqual(reopened.verify("287082"), (401, 0))
        self.assertEqual(reopened.verify(reopened._code(2)), (204, 0))

    def test_concurrent_consumption_is_atomic(self):
        with ThreadPoolExecutor(4) as pool:
            outcomes = list(pool.map(self.mfa.verify, ["287082"] * 4))
        self.assertCountEqual(outcomes, [(204, 0)] + [(401, 0)] * 3)

    def test_finite_global_window_survives_reopening(self):
        for bad in (None, "", " 287082", "287082 ", "１２３４５６"):
            self.assertEqual(self.mfa.verify(bad), (401, 0))
        self.clock.return_value = 3000
        for _ in range(MAX_GUESSES):
            self.assertEqual(self.mfa.verify("000000"), (401, 0))
        reopened = StudioMFA(TEST_KEY, self.path, self.clock)
        self.assertEqual(reopened.verify(reopened._code(100)), (429, GUESS_WINDOW))
        self.clock.return_value += GUESS_WINDOW
        self.assertEqual(reopened.verify(reopened._code(self.clock.return_value // 30)), (204, 0))

    def test_credential_is_strict_and_missing_file_does_not_allow_login(self):
        path = self.root / "studio-totp"
        with self.assertRaises(FileNotFoundError):
            StudioMFA.from_credentials(self.root, self.root)
        path.write_bytes(b"short")
        with self.assertRaises(ValueError):
            StudioMFA.from_credentials(self.root, self.root)
        path.write_bytes(b"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ\n")
        self.assertEqual(StudioMFA.from_credentials(self.root, self.root)._code(1), "287082")


class FixtureOrigin(BaseHTTPRequestHandler):
    def reply_json(self, status, payload, headers=()):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        for key, value in headers:
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        self.record_private_headers()
        if self.path == "/api/internal/studio-activate":
            trusted = self.headers.get("X-AsmBlog-Session-Approval") == "cd" * 32
            candidate = self.headers.get("Cookie", "").split(";")[0] == SESSION
            if not trusted or not candidate or self.server.deny_activation:
                return self.reply_json(403, b"{}")
            self.server.activations += 1
            return self.reply_json(204, b"")
        cookies = SimpleCookie(self.headers.get("Cookie", ""))
        author = cookies.get("asmblog_studio")
        if self.path == "/api/studio/session" and (not self.server.activations or not author or
                                                   f"asmblog_studio={author.value}" != SESSION):
            return self.reply_json(401, b'{}')
        self.reply_json(200, b'{"ok":true}')

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self.record_private_headers()
        body = b'{"ok":true}'
        if self.path == "/api/studio/logout":
            return self.reply_json(200, body, [("Set-Cookie", "asmblog_studio=; Path=/; Max-Age=0")])
        headers = [("X-AsmBlog-Password-Success", "studio"),
                   ("X-AsmBlog-Password-Reply", body.decode())]
        if self.path.rstrip("/") == "/api/studio/login":
            headers.append(("Set-Cookie", SESSION + "; Path=/; HttpOnly; SameSite=Strict"))
        self.reply_json(200, body, headers)

    def record_private_headers(self):
        self.server.received_code |= "X-AsmBlog-Studio-Code" in self.headers
        self.server.received_phone |= "__Host-asm_studio_phone=" in self.headers.get("Cookie", "")

    def log_message(self, *args):
        pass


class StudioProxyTest(unittest.TestCase):
    def start_server(self, server):
        worker = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .02})
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(worker.join)
        self.addCleanup(server.shutdown)

    def test_factor_required_before_caddy_delivers_session(self):
        executable = os.getenv("ASMBLOG_TEST_CADDY") or shutil.which("caddy")
        if not executable:
            self.skipTest("Caddy is needed for the local proxy integration fixture")
        work = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.origin = ThreadingHTTPServer(("127.0.0.1", 0), FixtureOrigin)
        self.origin.received_code = False
        self.origin.received_phone = False
        self.origin.activations = 0
        self.origin.deny_activation = False
        self.start_server(self.origin)
        registry = VisitorRegistry(work / "visitors")
        self.addCleanup(registry.close)
        clock = Mock(return_value=59)
        mfa = StudioMFA(TEST_KEY, work / "state.sqlite3", clock)
        with closing(socket.socket()) as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        site = f"http://127.0.0.1:{port}"
        networks = Mock()
        networks.hosting.return_value = False
        policy = gate.Gate(networks, site, registry, "ab" * 32, mfa)
        service = gate.Server(("127.0.0.1", 0), policy)
        self.start_server(service)
        backend = f"127.0.0.1:{self.origin.server_port}"
        internal = f"127.0.0.1:{service.server_port}"
        for name, src in (("visitor.caddy", "ops/trafficgate/caddy.conf"),
                          ("outcome.route", "ops/asmblog-password-result.route")):
            contents = (ROOT / src).read_text(encoding="utf-8").replace("127.0.0.1:8091", internal)
            # Model a normal remote browser, so the real gate can issue and recognize its visitor cookie.
            if name == "visitor.caddy":
                contents = contents.replace("{http.request.remote.host}", "192.0.2.17")
            (work / name).write_text(contents)
        cfg = (ROOT / "ops/asmblog-security.caddy").read_text(encoding="utf-8")
        cfg = cfg.replace("SITE_ORIGIN", site).replace("BACKEND_ADDR", backend).replace("127.0.0.1:8091", internal)
        cfg = cfg.replace("import /etc/caddy/asmblog-watch-*.route", "")
        cfg = cfg.replace("/etc/caddy/asmblog-trafficgate.caddy", f'"{(work / "visitor.caddy").as_posix()}"')
        cfg = cfg.replace("/etc/caddy/asmblog-password-result.route", f'"{(work / "outcome.route").as_posix()}"')
        cfg = cfg.replace("/var/log/caddy/asmblog-access.log", f'"{(work / "access.log").as_posix()}"')
        (work / "Caddyfile").write_text("{\n admin off\n auto_https off\n}\n" + site + " {\n" + cfg + "\n}\n")
        env = {**os.environ, "HOME":str(work), "AppData":str(work), "XDG_DATA_HOME":str(work),
               "XDG_CONFIG_HOME":str(work), "ASMBLOG_VISITOR_ADMIN":"ab" * 32, "ASMBLOG_STUDIO_APPROVAL":"cd" * 32}
        with (work / "caddy.log").open("wb") as log:
            proc = subprocess.Popen([executable, "run", "--config", str(work / "Caddyfile"),
                                     "--adapter", "caddyfile"], cwd=work, env=env, stdout=log, stderr=log)
            def stop():
                proc.terminate()
                proc.wait(timeout=5)
            self.addCleanup(stop)

        def get(path, method="GET", **headers):
            with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=3)) as c:
                c.request(method, path, b"{}" if method=="POST" and path != "/api/studio/phone" else None, headers)
                response = c.getresponse()
                body = response.read()
                return response.status, response.getheader("Set-Cookie"), json.loads(body) if body else None

        for _ in range(75):
            if proc.poll() is not None:
                self.fail("Caddy failed to start: " + (work / "caddy.log").read_text(errors="replace")[-1500:])
            try:
                status, visitor_cookie, _ = get("/")
                break
            except OSError:
                time.sleep(.05)
        self.assertEqual(status, 200)
        self.assertTrue(visitor_cookie.startswith("__Host-asm_visitor="))
        self.assertNotIn("{", visitor_cookie)
        mark = visitor_cookie.split(";", 1)[0]
        name, value = mark.split("=", 1)
        original_id = registry.cookie_id(value)
        self.assertIsNotNone(original_id)
        self.assertIsNone(get("/", Cookie=mark)[1])
        changed = value[:-1] + ("0" if value[-1] != "0" else "1")
        for case, invalid in (("malformed", "invalid"), ("changed signature", changed)):
            with self.subTest(visitor_cookie=case):
                self.assertIsNone(registry.cookie_id(invalid))
                status, replacement, _ = get("/", Cookie=f"{name}={invalid}")
                self.assertEqual(status, 200)
                self.assertIsNotNone(replacement)
                replacement_pair = replacement.split(";", 1)[0]
                new_name, new_value = replacement_pair.split("=", 1)
                self.assertEqual(new_name, name)
                new_id = registry.cookie_id(new_value)
                self.assertIsNotNone(new_id)
                self.assertNotEqual(new_id, original_id)
                self.assertEqual(get("/api/studio/session", Cookie=replacement_pair)[:2], (401, None))
        for code in ("", "000000"):
            status, issued, _ = get("/api/studio/login", "POST", **{"X-AsmBlog-Studio-Code": code})
            self.assertEqual((status, issued), (401, None))
        self.assertEqual(self.origin.activations, 0)
        valid = {"X-AsmBlog-Studio-Code": "287082"}
        status, issued, answer = get("/api/studio/login", "POST", **valid)
        self.assertEqual((status, answer), (200, {"ok": True}))
        self.assertIsNotNone(issued)
        self.assertEqual((status, issued.split(";")[0], answer), (200, SESSION, {"ok":True}))
        self.assertEqual(self.origin.activations, 1)
        status, issued, _ = get("/api/studio/login", "POST", **valid)
        self.assertEqual((status, issued), (401, None))
        self.assertEqual(get("/api/studio/settings", "POST", Cookie=SESSION), (200, None, {"ok":True}))
        status, clear, _ = get("/api/studio/logout", "POST", Cookie=SESSION)
        self.assertEqual((status, clear.split(";")[0]), (200, "asmblog_studio="))
        self.assertFalse(self.origin.received_code)
        self.assertEqual(get("/api/internal/studio-activate")[0], 404)
        self.origin.deny_activation = True
        clock.return_value = 89
        self.assertEqual(get("/api/studio/login", "POST", **{"X-AsmBlog-Studio-Code":mfa._code(2)})[:2],
                         (403, None))
        policy.studio_mfa = None
        with policy.lock:  # Isolate the missing-credential check from CAPTCHA rate limiting.
            policy.states.clear()
        self.assertEqual(get("/api/studio/login", "POST", **valid)[:2], (503, None))
        policy.studio_mfa = mfa
        self.origin.deny_activation = False
        self.check_reserved_login(get, policy, clock, mfa, site)
        self.assertFalse(self.origin.received_phone)
        self.assertFalse(self.origin.received_code)

    def check_reserved_login(self, get, policy, clock, mfa, site):
        phone_path = "/api/studio/phone"
        author = {"Cookie": SESSION, "Origin": site}
        clock.return_value = 3000
        fresh = {"X-AsmBlog-Studio-Code": mfa._code(100)}
        self.assertEqual(get(phone_path, "POST", Origin=site, **fresh)[0], 401)
        self.assertEqual(get(phone_path, "POST", Cookie=SESSION, **fresh)[0], 403)
        self.assertEqual(get(phone_path, "POST", Cookie=SESSION, Origin="https://other.example", **fresh)[0], 403)
        self.assertEqual(get(phone_path, **author)[2], {"trusted": False})
        self.assertEqual(get(phone_path, "POST", **author)[0], 401)
        status, issued, result = get(phone_path, "POST", **author, **fresh)
        self.assertEqual((status, result), (200, {"trusted": True}))
        cookie = SimpleCookie(issued)["__Host-asm_studio_phone"]
        self.assertTrue(cookie["secure"] and cookie["httponly"])
        self.assertEqual((cookie["path"], cookie["samesite"].lower(), cookie["domain"]), ("/", "strict", ""))
        phone = cookie.key + "=" + cookie.value
        owner_phone = {"Cookie": SESSION + "; " + phone, "Origin": site}
        self.assertEqual(get(phone_path, **owner_phone)[2], {"trusted": True})
        self.assertEqual(get("/api/studio/session", Cookie=phone)[0], 401)
        self.assertEqual(get("/api/studio/session", Cookie=owner_phone["Cookie"])[0], 200)
        self.assertEqual(get(phone_path, "POST", **owner_phone, **fresh)[0], 401)

        def login(browser_cookie, code):
            # Each request models a fresh network. The test isolates Studio's shared
            # verification budget from the independent per-network CAPTCHA decision.
            with policy.lock:
                policy.states.clear()
            return get("/api/studio/login", "POST", Cookie=browser_cookie, **{"X-AsmBlog-Studio-Code": code})

        clock.return_value += 30
        valid = mfa._code(101)
        for _ in range(MAX_GUESSES):
            self.assertEqual(login("", "000000")[:2], (401, None))
        self.assertEqual(login("__Host-asm_studio_phone=" + "0" * 64, valid)[:2], (429, None))
        self.assertEqual(login(phone, "000000")[:2], (401, None))
        self.assertEqual(login(phone, valid)[0], 200)
        self.assertEqual(login(phone, valid)[:2], (401, None))
        self.assertEqual(login("", valid)[:2], (429, None))
        self.assertEqual(get(phone_path, "DELETE", **owner_phone)[0], 200)
        self.assertEqual(get(phone_path, **owner_phone)[2], {"trusted": False})
        self.assertEqual(login(phone, valid)[:2], (429, None))


if __name__ == "__main__":
    unittest.main()
