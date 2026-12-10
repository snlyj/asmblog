"""Compatibility and fail-closed checks, using only local synthetic credentials."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "asmblog"
PASSWORD = "sample phrase for regression"
SHA = hashlib.sha256(PASSWORD.encode()).hexdigest()


def test_session_clock():
    """Use the built assembly and a monotonic fixture clock, without sleeping."""
    with tempfile.TemporaryDirectory() as td:
        work = Path(td)
        studio = work / "session.o"
        build = ROOT / "build"
        subprocess.run(["objcopy", "--globalize-symbol=session_store", "--globalize-symbol=session_verify",
                        build / "studio.o", studio], check=True)
        driver = work / "clock.c"
        driver.write_text("""
#include <assert.h>
#include <stddef.h>
#include <stdint.h>
static uint64_t now = 100000;
uint64_t __wrap_mono_sec(void) { return now; }
extern int session_store(const char *);
extern int session_verify(const char *, size_t);
int main(void) {
    char token[64] = { 'x' };
    assert(session_store(token));
    now += 3600;
    assert(!session_verify(token, sizeof token)); /* idle */
    assert(session_store(token));
    for (int i = 0; i < 47; i++) {
        now += 1800;
        assert(session_verify(token, sizeof token));
    }
    now += 1800;
    assert(!session_verify(token, sizeof token)); /* absolute despite activity */
}
""")
        objects = [p for p in build.glob("*.o") if p.name not in {"main.o", "studio.o"}]
        binary = work / "clock"
        subprocess.run(["cc", "-no-pie", "-Wl,-z,noexecstack", "-Wl,--wrap=mono_sec",
                        "-o", binary, driver, studio, *objects, "-largon2", "-pthread"], check=True)
        subprocess.run([binary], check=True)


def run():
    with tempfile.TemporaryDirectory() as td:
        site = Path(td) / "site"
        subprocess.run([BIN, "init", site], check=True, stdout=subprocess.DEVNULL)
        cfg = site / "config.ini"
        with cfg.open("ab") as stream:
            stream.write(("\nstudio_pass_sha256 = " + SHA + "\n").encode())
        article = site / "content/posts/example-private.md"
        article.write_text(f'---\ntitle: "Test"\nslug: example-private\npassword_sha256: "{SHA}"\n---\nSYNTHETIC-ONLY-BODY\n')
        migrate = [sys.executable, ROOT / "ops/migrate-passwords.py", "--binary", BIN, "--site", site]
        assert subprocess.run([*migrate, "--check"], capture_output=True).returncode == 1
        subprocess.run(migrate, check=True, capture_output=True)
        subprocess.run([*migrate, "--check"], check=True, capture_output=True)
        config, post = cfg.read_text(), article.read_text()
        assert SHA not in config and SHA not in post
        verifier = config.split("studio_pass_sha256 = ")[-1].splitlines()[0]
        assert verifier.startswith("s256:$argon2id$") and verifier not in post
        subprocess.run(migrate, check=True, capture_output=True)
        assert (cfg.read_text(), article.read_text()) == (config, post)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = {**os.environ, "ASMBLOG_DEV_PLAINTEXT_BACKUP": "", "ASMBLOG_DEV_DIRECT_LOGIN": "1"}
        command = [BIN, "serve", "-d", site, "-p", str(port)]
        def req(path, payload=None, cookie=""):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            try:
                conn.request("POST" if payload is not None else "GET", path,
                             json.dumps(payload) if payload is not None else None,
                             {"Content-Type": "application/json", "Cookie": cookie})
                res = conn.getresponse()
                return res.status, res.getheader("Set-Cookie", ""), res.read()
            finally:
                conn.close()
        def ready():
            for _ in range(50):
                try:
                    if req("/healthz")[0] == 200:
                        return
                except OSError:
                    time.sleep(.05)
            raise RuntimeError("Temporary site unavailable")
        proc = subprocess.Popen(command, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            ready()
            assert b"SYNTHETIC-ONLY-BODY" not in req("/post/example-private/")[2]
            assert req("/api/studio/login", {"password": SHA})[0] == 401
            code, cookie, _ = req("/api/studio/login", {"password": PASSWORD})
            assert code == 200 and "Max-Age=86400" in cookie
            cookie = cookie.split(";", 1)[0]
            assert req("/api/studio/session", cookie=cookie)[0] == 200
            assert req("/api/studio/backup", cookie=cookie)[0] >= 500
            code, cleared, _ = req("/api/studio/logout", {}, "")
            assert code == 401 and "Max-Age=0" in cleared
            assert req("/api/studio/session", cookie=cookie)[0] == 200
            assert req("/api/studio/logout", {}, cookie)[0] == 200
            assert req("/api/studio/session", cookie=cookie)[0] == 401
            code, reader, _ = req("/api/post/unlock", {"slug": "example-private", "password": PASSWORD})
            assert code == 200
            assert b"SYNTHETIC-ONLY-BODY" in req("/post/example-private/", cookie=reader.split(";", 1)[0])[2]
        finally:
            proc.terminate()
            proc.wait(timeout=5)

        env.pop("ASMBLOG_DEV_DIRECT_LOGIN")
        proc = subprocess.Popen(command, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            ready()
            code, candidate, _ = req("/api/studio/login", {"password": PASSWORD})
            assert code == 200 and candidate
            candidate = candidate.split(";", 1)[0]
            assert req("/api/studio/session", cookie=candidate)[0] == 401
            assert req("/api/internal/studio-activate", cookie=candidate)[0] == 403
            assert req("/api/studio/session", cookie=candidate)[0] == 401
        finally:
            proc.terminate()
            proc.wait(timeout=5)


if __name__ == "__main__":
    run()
    test_session_clock()
    print("[PASS] salted verifier migration, authorized reads, fail-closed backup")
