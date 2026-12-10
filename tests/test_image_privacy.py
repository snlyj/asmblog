"""Exercise lossless metadata filtering through the real author upload endpoint."""
import base64
import hashlib
import os
import http.cookiejar
import json
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, Request, build_opener
import zlib


# Browser-generated solid 2x3 test images.
JPEG = base64.b64decode("/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z")
WEBP = base64.b64decode("UklGRgYCAABXRUJQVlA4WAoAAAAgAAAAAQAAAgAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggGAAAADABAJ0BKgIAAwABQCYlpAADcAD+/TZoAA==")
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAFklEQVR4AWJiYGD4D8IgBpBmYIAzAAAAAP//bxDlJQAAAAZJREFUAwAqXQIFX9UP2gAAAABJRU5ErkJggg==")
NOTE = b"synthetic-private-label"


def jpeg_segment(kind, data):
    return bytes((0xff, kind)) + struct.pack(">H", 2 + len(data)) + data


def tiff(order, orientation, private):
    prefix = b"II" if order == "<" else b"MM"
    count = 3 if private else 1
    table = struct.pack(order + "HIH", 42, 8, count)
    table += struct.pack(order + "HHIH", 0x0112, 3, 1, orientation) + bytes(2)
    if private:
        owner_offset = 8 + 2 + 12 * count + 4
        gps_offset = owner_offset + len(NOTE) + 1
        table += struct.pack(order + "HHII", 0x8825, 4, 1, gps_offset)
        table += struct.pack(order + "HHII", 0xA430, 2, len(NOTE) + 1, owner_offset)
        gps = struct.pack(order + "HHHI", 1, 1, 2, 2) + b"N\0\0\0" + bytes(4)
        return prefix + table + bytes(4) + NOTE + b"\0" + gps
    return prefix + table + bytes(4)


def png_chunk(kind, data):
    return (struct.pack(">I", len(data)) + kind + data
            + struct.pack(">I", zlib.crc32(kind + data)))


def riff_chunk(kind, data):
    return kind + struct.pack("<I", len(data)) + data + bytes(len(data) % 2)


def webp_image(chunks):
    return b"RIFF" + struct.pack("<I", len(chunks) + 4) + b"WEBP" + chunks


def test_upload(binary, site, known_icc=None):
    subprocess.run([binary, "init", site], check=True, stdout=subprocess.DEVNULL)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    with (site / "config.ini").open("a") as config:
        config.write(f"\nbind_address = 127.0.0.1\nsite_url = {base}\n")
        config.write(f"studio_pass_sha256 = {hashlib.sha256(b'fixture-author').hexdigest()}\n")
    client = build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(path, data=None, mime="application/octet-stream"):
        req = Request(base + path, data=data, headers={"Origin": base, "Content-Type": mime})
        try:
            with client.open(req, timeout=4) as res:
                return res.status, res.read()
        except HTTPError as err:
            return err.code, err.read()

    def upload(data, expected=201):
        code, result = request("/api/studio/upload", data)
        assert code == expected, (code, result)
        if expected != 201:
            assert "url" not in json.loads(result)
            return result
        name = json.loads(result)["url"].split("/")[-1]
        return (site / "content" / "uploads" / name).read_bytes()

    with subprocess.Popen([binary, "serve", "-d", site, "-p", str(port)],
                          env={**os.environ, "ASMBLOG_DEV_DIRECT_LOGIN": "1"},
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proc:
        try:
            for _ in range(80):
                try:
                    request("/")
                    break
                except URLError:
                    if proc.poll() is not None:
                        raise RuntimeError("temporary server exited")
                    time.sleep(.05)
            assert request("/api/studio/login", b'{"password":"fixture-author"}', "application/json")[0] == 200

            clean_jpeg = upload(JPEG)
            # The browser fixture carries its actual, unmodified standard sRGB profile.
            assert b"ICC_PROFILE\0" in clean_jpeg
            for order in ("<", ">"):
                for orientation in range(1, 9):
                    metadata = jpeg_segment(0xe1, b"Exif\0\0" + tiff(order, orientation, True))
                    original = JPEG[:2] + metadata + jpeg_segment(0xfe, NOTE) + JPEG[2:] + NOTE
                    canonical = b""
                    if orientation != 1:
                        canonical = jpeg_segment(0xe1, b"Exif\0\0" + tiff("<", orientation, False))
                    assert upload(original) == clean_jpeg[:2] + canonical + clean_jpeg[2:]
            bad_profile = jpeg_segment(0xe2, b"ICC_PROFILE\0\x01\x01" + NOTE)
            assert b"image_color_profile" in upload(JPEG[:2] + bad_profile + JPEG[2:], 422)
            if known_icc is not None:
                profile = known_icc.read_bytes()
                assert hashlib.sha256(profile).hexdigest() == "2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e"
                safe_profile = jpeg_segment(0xe2, b"ICC_PROFILE\0\x01\x01" + profile)
                assert upload(JPEG[:2] + safe_profile + JPEG[2:]) == clean_jpeg[:2] + safe_profile + clean_jpeg[2:]

            clean_png = upload(PNG)
            # Exercise the entire normal publish lifecycle using a valid, harmless image.
            _, receipt = request("/api/studio/upload", PNG)
            url = json.loads(receipt)["url"]
            guest = build_opener()
            def guest_image():
                try:
                    response = guest.open(base + url, timeout=4)
                except HTTPError as error:
                    response = error
                with response:
                    return response.status, response.read()
            assert guest_image()[0] == 404
            assert request(url) == (200, clean_png)
            gallery = json.dumps([{"id": "fixture", "url": url, "thumb": url, "title": ""}]).encode()
            assert request("/api/studio/gallery", gallery, "application/json")[0] == 200
            assert guest_image() == (200, clean_png)
            assert request("/api/studio/gallery", b"[]", "application/json")[0] == 200
            assert guest_image()[0] == 404
            assert upload(PNG[:33] + png_chunk(b"tEXt", b"Author\0" + NOTE)
                          + png_chunk(b"eXIf", tiff("<", 1, True)) + PNG[33:] + NOTE) == clean_png
            apng = png_chunk(b"acTL", struct.pack(">II", 1, 0)) + png_chunk(b"fcTL", struct.pack(">IIIIIHHBB", 0, 2, 3, 0, 0, 1, 10, 0, 0))
            assert upload(PNG[:33] + apng + png_chunk(b"tEXt", b"Author\0" + NOTE) + PNG[33:]) == clean_png[:33] + apng + clean_png[33:]
            upload(PNG[:33] + png_chunk(b"eXIf", tiff("<", 8, False)) + PNG[33:], 400)
            upload(PNG[:36], 400)

            header = b"GIF89a\x01\0\x01\0\x80\0\0" + bytes(6)
            loop = b"!\xff\x0bNETSCAPE2.0\x03\x01\0\0\0"
            frame = b"!\xf9\x04\0\n\0\0\0,\0\0\0\0\x01\0\x01\0\0\x02\x02D\x01\0"
            gif = header + loop + frame * 2 + b";"
            comment = b"!\xfe" + bytes((len(NOTE),)) + NOTE + b"\0"
            assert upload(header + loop + frame + comment + frame + b";" + NOTE) == gif
            upload(gif[:-3], 400)

            clean_webp = upload(WEBP)
            assert upload(webp_image(WEBP[12:] + riff_chunk(b"XMP ", NOTE)) + NOTE) == clean_webp
            # VP8X, ANIM and ANMF are structural; the per-frame VP8 stream stays identical.
            extended = riff_chunk(b"VP8X", bytes((2, 0, 0, 0, 1, 0, 0, 2, 0, 0)))
            animation = riff_chunk(b"ANIM", bytes(6))
            frame_header = bytes(6) + bytes((1, 0, 0, 2, 0, 0, 10, 0, 0, 0))
            raster = WEBP[WEBP.index(b"VP8 "):]
            frames = riff_chunk(b"ANMF", frame_header + raster) * 2
            expected = webp_image(extended + animation + frames)
            assert upload(webp_image(extended + riff_chunk(b"XMP ", NOTE) + animation + frames)) == expected
            upload(webp_image(extended + riff_chunk(b"ANMF", frame_header + riff_chunk(b"XMP ", NOTE))), 400)
        finally:
            proc.terminate()
            proc.wait(timeout=5)


if __name__ == "__main__":
    binary = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "asmblog"
    icc = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    with tempfile.TemporaryDirectory(prefix="asmblog-upload-privacy-") as scratch:
        test_upload(binary, Path(scratch), icc)
    print("[PASS] image privacy, orientation, unknown profiles and animation preservation")
