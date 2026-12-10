"""Regression checks for backups and deferred counters, run in a disposable site."""
import hashlib
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


def run(binary, site):
    subprocess.run([binary, "init", site], check=True, stdout=subprocess.DEVNULL)
    password = "backup-regression"
    config = site / "config.ini"
    with config.open("a") as f:
        f.write("\nstudio_pass_sha256 = " + hashlib.sha256(password.encode()).hexdigest() + "\n")
    posts = site / "content/posts"
    for length in (96, 97, 98, 120):
        (posts / ("a" * length + ".md")).write_text("test post " + str(length))

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    cookie = ""

    def request(path, payload=None, method=None):
        headers = {"Cookie": cookie, "Content-Type": "application/json"}
        data = json.dumps(payload).encode() if payload is not None else None
        req = Request(f"http://127.0.0.1:{port}" + path, data=data, headers=headers, method=method)
        try:
            response = urlopen(req, timeout=3)
        except HTTPError as e:
            response = e
        with response:
            return response.status, response.headers, response.read()

    with subprocess.Popen([binary, "serve", "-d", site, "-p", str(port)],
                          env={**os.environ, "ASMBLOG_DEV_PLAINTEXT_BACKUP": "1", "ASMBLOG_DEV_DIRECT_LOGIN": "1"}) as proc:
        try:
            for _ in range(60):
                try:
                    if request("/healthz")[0] == 200:
                        break
                except URLError:
                    if proc.poll() is not None:
                        raise RuntimeError("Test server exited during startup")
                time.sleep(0.05)
            backup = "/api/studio/backup"
            marker = site / ".encrypted-backup"
            marker.mkdir()
            latest = marker / "latest.tar.gz.cms"
            latest.write_bytes(b"private snapshot fixture")
            assert request(backup)[0] == 401
            status, headers, _ = request("/api/studio/login", {"password": password})
            assert status == 200
            cookie = headers["Set-Cookie"].split(";", 1)[0]

            for content in (bytes(range(256)) * 1024, b"replacement snapshot"):
                staged = marker / "staged"
                staged.write_bytes(content)
                staged.replace(latest)
                status, headers, body = request(backup)
                assert status == 200 and body == content
                assert headers.get_content_type() == "application/pkcs7-mime"
                assert headers.get_filename() == "asmblog-backup.tar.gz.cms"
                assert headers.get_content_disposition() == "attachment"
                assert "no-store" in headers["Cache-Control"]
                status, headers, body = request(backup, method="HEAD")
                assert status == 200 and body == b""
                assert int(headers["Content-Length"]) == len(content)

            latest.unlink()
            assert request(backup)[0] >= 500
            latest.touch()
            assert request(backup)[0] >= 500
            latest.unlink()
            latest.symlink_to(config)
            assert request(backup)[0] >= 500
            latest.unlink()
            marker.rmdir()

            status, headers, body = request(backup)
            assert status == 200
            assert headers.get_content_type() == "application/x-tar"
            with tarfile.open(fileobj=io.BytesIO(body)) as archive:
                expected = {"asmblog-backup/content/posts/" + f.name: f.read_bytes()
                            for f in posts.iterdir() if not f.name.startswith(".")}
                members = {m.name: archive.extractfile(m).read() for m in archive
                           if m.name.startswith("asmblog-backup/content/posts/")}
                assert members == expected

            # An absent optional file is fine; an existing unreadable member must abort.
            bad_metadata = site / "content/gallery.json"
            bad_metadata.mkdir()
            assert request(backup)[0] == 500
            bad_metadata.rmdir()

            stats = site / "content/stats.txt"
            blocker = site / "content/.stats.txt.tmp"
            blocker.mkdir()
            hit = {"slug": "hello-world"}
            assert json.loads(request("/api/stats/view", hit)[2])["views"] == 1
            assert request(backup)[0] == 500
            blocker.rmdir()
            for _ in range(90):
                if stats.exists() and stats.read_text().strip() == "hello-world 1 0":
                    break
                time.sleep(0.1)
            assert stats.read_text().strip() == "hello-world 1 0"
            assert json.loads(request("/api/stats/like", hit)[2])["likes"] == 1
            proc.terminate()
            assert proc.wait(timeout=5) == 0
            assert stats.read_text().strip() == "hello-world 1 1"
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()


if __name__ == "__main__":
    binary = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "asmblog"
    with tempfile.TemporaryDirectory(prefix="asmblog-backup-stats-") as tmp:
        # Redirect the fixed deployment path in a disposable binary. This tests
        # opt-in and fallback without root or a mount in the host's /run.
        original = b"/run/asmblog-encrypted-backup\0"
        fixture = b".encrypted-backup\0".ljust(len(original), b"\0")
        image = binary.read_bytes()
        assert image.count(original) == 1
        test_binary = Path(tmp) / "asmblog"
        test_binary.write_bytes(image.replace(original, fixture))
        test_binary.chmod(0o700)
        run(test_binary, Path(tmp) / "site")
    print("[PASS] encrypted snapshot download, archive membership, backup failures, counter retry and final flush")
