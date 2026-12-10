"""Local smoke tests for the host monitor; HTTPS fixtures only listen on loopback."""
import contextlib
import http.server
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import tempfile
import threading
import unittest


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("health_check", ROOT / "ops/health/check.py")
health = importlib.util.module_from_spec(spec)
spec.loader.exec_module(health)


class HealthTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("openssl"), "HTTPS fixture requires openssl")
    def test_verified_loopback_homepage(self):
        host = "asmblog-health.example.invalid"
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.server.host = self.headers.get("Host")
                status, body = self.server.fixture
                self.send_response(status)
                self.send_header("Content-Type", "text/html")
                self.send_header("Location", "/__verify/?next=%2F")
                self.send_header("Content-Length", str(len(body) + self.server.extra))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        with tempfile.TemporaryDirectory() as directory:
            cert, key = (Path(directory) / name for name in ("cert.pem", "key.pem"))
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                            "-keyout", str(key), "-out", str(cert), "-days", "1",
                            "-subj", f"/CN={host}", "-addext", f"subjectAltName=DNS:{host}"],
                           check=True, capture_output=True, timeout=15)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(cert, key)
            names = []
            tls.set_servername_callback(lambda _, name, __: names.append(name))
            trusted = ssl.create_default_context(cafile=str(cert))
            with http.server.HTTPServer(("127.0.0.1", 0), Handler) as server:
                port = server.server_port
                server.socket = tls.wrap_socket(server.socket, server_side=True)
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
                thread.start()
                try:
                    server.extra = 0
                    for theme in ("default", "sky-ribbon"):
                        folder = ROOT / "site/themes" / theme
                        page = (folder / "layout.html").read_bytes().replace(
                            b"{{{ body }}}", (folder / "index.html").read_bytes())
                        server.fixture = (200, page)
                        self.assertIsNone(health.probe_homepage(host, port, trusted))
                    self.assertEqual(server.host, f"{host}:{port}")
                    self.assertIn(host, names)
                    with self.assertRaises(ssl.SSLCertVerificationError):
                        health.probe_homepage("wrong.example.invalid", port, trusted)
                    with self.assertRaises(ssl.SSLCertVerificationError):
                        health.probe_homepage(host, port)
                    server.fixture = (303, b"")
                    self.assertIn("verification required", health.probe_homepage(host, port, trusted))
                    server.fixture = (200, b"<html>Caddy</html>")
                    self.assertIn("markers missing", health.probe_homepage(host, port, trusted))
                    server.extra = 1
                    self.assertIn("incomplete", health.probe_homepage(host, port, trusted))
                finally:
                    server.shutdown()
                    thread.join()

    def test_backup_and_transition_history(self):
        with tempfile.TemporaryDirectory() as directory:
            backup = Path(directory) / "latest.tar.gz.cms"
            now = 1796000000
            self.assertIsNotNone(health.check_backup(backup, now))
            backup.touch()
            self.assertIsNotNone(health.check_backup(backup, now))
            backup.write_bytes(b"test fixture")
            for age, healthy in ((0, True), (36 * 3600 + 1, False), (-301, False)):
                os.utime(backup, (now - age, now - age))
                self.assertEqual(health.check_backup(backup, now) is None, healthy)

            records = Path(directory) / "status.json"
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                for offset, reason in ((0, None), (100, "stale"), (200, "stale"),
                                       (100 + health.REMINDER, "stale"), (200 + health.REMINDER, None)):
                    self.assertEqual(health.record(records, {"backup": reason}, now + offset), bool(reason))
            self.assertEqual(output.getvalue().splitlines(),
                             ["ALERT backup stale", "ALERT backup stale", "RECOVERED backup"])
            self.assertEqual(json.loads(records.read_text())["issues"], {})


if __name__ == "__main__":
    unittest.main()
