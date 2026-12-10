"""Exercise the author, reader, public gallery and static-export boundaries."""
import hashlib
import http.cookiejar
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPCookieProcessor, Request


def test_visibility(binary, site):
    subprocess.run([binary, "init", site], check=True, stdout=subprocess.DEVNULL)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    digest = lambda value: hashlib.sha256(value.encode()).hexdigest()
    with (site / "config.ini").open("a") as config:
        config.write(f"\nbind_address = 127.0.0.1\nsite_url = {base}\n")
        config.write(f"studio_pass_sha256 = {digest('test-author')}\n")
        config.write("avatar_url = /uploads/avatar.png\n")
    content = site / "content"
    uploads = content / "uploads"
    uploads.mkdir(exist_ok=True)
    public = {"avatar.png", "track.mp3", "published.jpg", "shared.jpg",
              "tile.webp", "tile-original.jpg", "tile-card.webp", "public file.png"}
    private = {"unused.png", "draft.png", "protected.webp", "protected.jpg", "other.jpg"}
    for name in public | private:
        (uploads / name).write_bytes(name.encode())
    album = uploads / "album"
    album.mkdir()
    (album / "photo.jpg").write_bytes(b"album photo")
    (uploads / "file-link.jpg").symlink_to("published.jpg")
    (uploads / "album-link").symlink_to("album", target_is_directory=True)
    posts = content / "posts"

    def post(slug, markdown, extra=""):
        (posts / (slug + ".md")).write_text(
            f'---\nslug: {slug}\ntitle: "{slug}"\ndate: 2026-12-03\n{extra}---\n{markdown}\n',
            encoding="utf-8")

    post("public", f"![photo]({base}/uploads/published.jpg)\n![photo](/uploads/public%20file.png)\n"
         "![remote](https://example.invalid/uploads/unused.png)")
    post("draft", "![draft](/uploads/draft.png)", "draft: true\n")
    post("private", "![preview](/uploads/protected.webp?orig=/uploads/protected.jpg)\n"
         "![shared](/uploads/shared.jpg)", f"password_sha256: {digest('reader-one')}\ncover: /uploads/protected.webp\n")
    post("other", "![another](/uploads/other.jpg)", f"password_sha256: {digest('reader-two')}\n")
    post("needs-repair", "Private body of malformed verifier.", "password_sha256: incomplete\n")
    (site / "themes/default/index.html").write_text("{{#posts}}{{ title }} {{ cover }}\n{{/posts}}")
    gallery = content / "gallery.json"
    gallery.write_text(json.dumps([{"url": "/uploads/tile.webp?orig=%2Fuploads%2Ftile-original.jpg",
                                    "thumb": "/uploads/tile-card.webp", "width": 1280, "height": 720},
                                   {"url": "/uploads/shared.jpg", "title": "/uploads/unused.png"}]))
    (content / "bgm.json").write_text('[{"url":"/uploads/track.mp3"}]')
    (content / "stats.txt").write_text("removed 2 1\nprivate 3 2\npublic 7 3\ndraft 8 4\n")

    guest, reader, author = [build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))
                             for _ in range(3)]

    def request(client, path, body=None, extra_headers=None, method=None):
        headers = {"Content-Type": "application/json", "Origin": base, **(extra_headers or {})}
        data = json.dumps(body).encode() if body is not None else None
        try:
            r = client.open(Request(base + path, data=data, headers=headers, method=method), timeout=3)
        except HTTPError as e:
            r = e
        with r:
            return r.status, r.headers, r.read()

    def media(client, name, **headers):
        return request(client, "/uploads/" + name.replace(" ", "%20"), extra_headers=headers)

    def exported():
        subprocess.run([binary, "build", "-d", site], check=True, stdout=subprocess.DEVNULL)
        return {p.name for p in (site / "dist/uploads").iterdir()}

    with subprocess.Popen([binary, "serve", "-d", site, "-p", str(port)],
                          env={**os.environ, "ASMBLOG_DEV_DIRECT_LOGIN": "1"}) as proc:
        try:
            for _ in range(100):
                try:
                    if request(guest, "/healthz")[0] == 200:
                        break
                except URLError:
                    if proc.poll() is not None:
                        raise RuntimeError("temporary server exited")
                    time.sleep(0.03)
            assert request(author, "/api/studio/login", {"password": "test-author"})[0] == 200
            st, hdr, body = request(guest, "/uploads/published.jpg", method="HEAD")
            assert st == 200 and int(hdr["Content-Length"]) == len(b"published.jpg") and body == b""
            assert request(author, "/uploads/album/photo.jpg")[2] == b"album photo"
            assert request(author, "/uploads/file-link.jpg")[0] == 404
            assert request(author, "/uploads/album-link/photo.jpg")[0] == 404
            totals = json.loads(request(guest, "/api/stats")[2])
            assert totals["total_views"] == 7 and totals["total_likes"] == 3
            assert [item["slug"] for item in totals["items"]] == ["public"]
            for slug in ("private", "removed", "draft"):
                assert request(guest, "/api/stats/" + slug)[0] == 404
            home = request(guest, "/")[2]
            assert b"private" in home and b"/uploads/protected.webp" not in home
            assert b"Private body of malformed verifier" not in request(guest, "/post/needs-repair/")[2]
            for name in public:
                st, hdr, body = media(guest, name)
                assert st == 200 and body == name.encode(), name
                assert "must-revalidate" in hdr["Cache-Control"]
            for name in private:
                assert media(guest, name)[0] == 404, name
                st, hdr, body = media(author, name)
                assert st == 200 and body == name.encode(), name
                assert "no-store" in hdr["Cache-Control"]
            assert request(reader, "/api/post/unlock", {"slug": "private", "password": "reader-one"})[0] == 200
            assert json.loads(request(reader, "/api/stats/private")[2])["views"] == 3
            assert b"shared.jpg" in request(reader, "/post/private/")[2]
            for name in ("protected.webp", "protected.jpg"):
                st, hdr, body = media(reader, name, Range="bytes=0-1")
                assert st == 206 and "no-store" in hdr["Cache-Control"] and body == name.encode()[:2]
                assert media(guest, name, **{"If-None-Match": hdr["ETag"]})[0] == 404
            for name in ("unused.png", "draft.png", "other.jpg"):
                assert media(reader, name)[0] == 404, name
            assert exported() == public
            gallery.write_text("[]")
            assert media(guest, "shared.jpg")[0] == 404
            assert media(reader, "shared.jpg")[0] == 200
            assert media(guest, "tile-original.jpg")[0] == 404
            assert media(guest, "tile-card.webp")[0] == 404
            assert exported() == public - {"shared.jpg", "tile.webp", "tile-original.jpg", "tile-card.webp"}
        finally:
            proc.terminate()
            proc.wait(timeout=5)


if __name__ == "__main__":
    binary = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "asmblog"
    with tempfile.TemporaryDirectory(prefix="asmblog-media-visibility-") as scratch:
        test_visibility(binary, Path(scratch))
    print("[PASS] public, author and unlocked media access, ranges, collection edits and static export")
