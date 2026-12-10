"""Short-lived human challenges. All media is rendered locally using the standard library."""

from collections import OrderedDict
from dataclasses import dataclass
from functools import lru_cache
from html import escape
from io import BytesIO
from pathlib import Path
import hmac
import math
import random
import secrets
import struct
import threading
import time
import wave
import zlib


DIGITS = 6
WIDTH, HEIGHT = 232, 78
AUDIO_RATE = 11025
FULLWIDTH = str.maketrans("０１２３４５６７８９", "0123456789")

# Hand-drawn strokes in an 8 by 14 coordinate space. The browser receives pixels.
STROKES = (
    (((4, 0), (6, .5), (7.5, 3), (8, 7), (7.4, 11), (6, 13.5), (4, 14),
      (2, 13.5), (.5, 11), (0, 7), (.6, 3), (2, .5), (4, 0)),),
    (((.8, 3.6), (4.4, .2), (4.4, 13.7)), ((1.4, 13.7), (7.2, 13.7))),
    (((.3, 3.8), (1.2, 1.3), (3, .2), (5.6, .2), (7.5, 1.7), (8, 4.4),
      (6.8, 7.1), (.5, 13.7), (8, 13.7)),),
    (((.5, 1.6), (2.6, .2), (5.7, .3), (7.5, 2.1), (7.4, 4.4), (6, 6),
      (3.5, 6.7), (6, 6.9), (7.7, 8.6), (8, 10.7), (7, 13), (5.3, 14),
      (2.5, 13.9), (.3, 12.4)),),
    (((6.2, 14), (6.2, .3), (0, 9.1), (8.5, 9.1)),),
    (((7.8, .5), (1.1, .5), (.6, 6.9), (2.8, 5.8), (5.4, 5.8), (7.4, 7),
      (8, 9.8), (7.2, 12.4), (5.2, 13.9), (2.7, 13.9), (.4, 12.5)),),
    (((7, .7), (5, .2), (2.7, 1.2), (1, 3.8), (.2, 7.4), (.5, 11.2),
      (2, 13.3), (4.4, 14), (6.8, 13.1), (8, 10.6), (7.5, 8.2),
      (5.9, 6.7), (3.4, 6.7), (.4, 8.7)),),
    (((.1, .6), (8.1, .6), (5, 6.7), (2.2, 14)),),
    (((4.1, 6.7), (1.6, 5.4), (.8, 3.4), (1.6, 1.4), (3.9, .1),
      (6.4, .9), (7.5, 2.9), (7.1, 4.8), (4.1, 6.7), (1.1, 8.5),
      (.2, 10.4), (1, 12.6), (3.5, 14), (6.1, 13.5), (7.9, 11.7),
      (7.8, 9.6), (6.6, 8.1), (4.1, 6.7)),),
    (((1.1, 13.5), (3.4, 14), (5.8, 12.7), (7.4, 9.7), (7.9, 5.5),
      (7.2, 2.3), (5.2, .4), (2.9, .3), (1, 1.8), (.2, 4.2), (.9, 6.7),
      (3, 8), (5.5, 7.9), (7.6, 6.2)),),
)


def _draw_line(pixels, start, end, width, shade):
    x0, y0 = start
    x1, y1 = end
    dx, dy = x1 - x0, y1 - y0
    length = max(1, math.ceil(max(abs(dx), abs(dy))))
    for step in range(length + 1):
        x = round(x0 + dx * step / length)
        y = round(y0 + dy * step / length)
        for row in range(max(0, y - width), min(HEIGHT, y + width + 1)):
            radius = math.isqrt(width * width - (row - y) ** 2)
            left, right = max(0, x - radius), min(WIDTH, x + radius + 1)
            if left < right:
                offset = row * WIDTH
                pixels[offset + left:offset + right] = bytes([shade]) * (right - left)


def _chunk(kind, data):
    crc = zlib.crc32(kind + data)
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)


@lru_cache(maxsize=64)
def _image(answer, seed):
    rng = random.Random(seed)
    pixels = bytearray([247]) * (WIDTH * HEIGHT)
    for _ in range(600):
        pixels[rng.randrange(len(pixels))] = rng.randrange(145, 236)
    for _ in range(3):
        y, phase = rng.randrange(12, HEIGHT - 12), rng.random() * math.tau
        amp, period = rng.uniform(3, 9), rng.uniform(27, 43)
        points = [(x, y + amp * math.sin(phase + x / period)) for x in range(0, WIDTH + 4, 4)]
        for a, b in zip(points, points[1:]):
            _draw_line(pixels, a, b, 1, 183)
    for index, digit in enumerate(answer):
        cx = 25 + index * 36 + rng.uniform(-2, 2)
        cy = HEIGHT / 2 + rng.uniform(-5, 5)
        angle = rng.uniform(-.21, .21)
        scale_x, scale_y = rng.uniform(2.25, 2.8), rng.uniform(2.7, 3.3)
        shear, wave_phase = rng.uniform(-.15, .15), rng.random() * math.tau
        shade, width = rng.randrange(16, 70), rng.choice((2, 2, 3))
        for stroke in STROKES[int(digit)]:
            points = []
            for x, y in stroke:
                dx, dy = (x - 4) * scale_x, (y - 7) * scale_y
                dx += dy * shear + 1.3 * math.sin(y / 4 + wave_phase)
                points.append((cx + dx * math.cos(angle) - dy * math.sin(angle),
                               cy + dx * math.sin(angle) + dy * math.cos(angle)))
            for a, b in zip(points, points[1:]):
                _draw_line(pixels, a, b, width, shade)
    rows = b"".join(b"\0" + pixels[i:i + WIDTH] for i in range(0, len(pixels), WIDTH))
    header = struct.pack(">IIBBBBB", WIDTH, HEIGHT, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", header) + _chunk(b"IDAT", zlib.compress(rows, 1)) + _chunk(b"IEND", b"")


@lru_cache(maxsize=1)
def _voice():
    # Offline eSpeak NG Mandarin digit recordings, 8-bit unsigned mono PCM.
    folder = Path(__file__).with_name("digits")
    samples = []
    for digit in range(10):
        with wave.open(str(folder / f"{digit}.wav"), "rb") as clip:
            if (clip.getframerate(), clip.getsampwidth(), clip.getnchannels()) != (AUDIO_RATE, 1, 1):
                raise ValueError("Unexpected digit recording format")
            samples.append(clip.readframes(clip.getnframes()))
    return samples


@lru_cache(maxsize=16)
def _audio(answer, seed):
    rng = random.Random(seed ^ 0x29F60)
    samples = _voice()
    sound = bytearray([128]) * (AUDIO_RATE // 12)
    for digit in answer:
        sample = samples[int(digit)]
        speed = rng.uniform(.91, 1.1)
        count = int(len(sample) / speed)
        sound.extend(sample[int(i * speed)] for i in range(count))
        sound.extend(b"\x80" * rng.randrange(AUDIO_RATE // 7, AUDIO_RATE // 4))
    buf = BytesIO()
    with wave.open(buf, "wb") as audio:
        audio.setparams((1, 1, AUDIO_RATE, 0, "NONE", "not compressed"))
        audio.writeframes(sound)
    return buf.getvalue()


def _local_url(value, fallback="/"):
    if (not isinstance(value, str) or not value.startswith("/") or value.startswith("//")
            or len(value) > 4096 or "\\" in value or any(ord(c) < 32 or ord(c) == 127 for c in value)):
        return fallback
    return value


@dataclass(frozen=True)
class _Ticket:
    client: str
    target: str
    expires: float
    answer: str
    seed: int


class ChallengeStore:
    def __init__(self, limit=4096, ttl=180):
        if limit < 1 or ttl <= 0:
            raise ValueError("Challenge capacity and lifetime must be positive")
        self.limit, self.ttl = limit, ttl
        self._tickets = OrderedDict()
        self._lock = threading.Lock()
        _voice()  # Catch missing or incorrectly installed resources at startup.

    def issue(self, client_key, return_to="/"):
        token = secrets.token_urlsafe(24)
        answer = f"{secrets.randbelow(10 ** DIGITS):0{DIGITS}d}"
        with self._lock:
            now = time.monotonic()
            while self._tickets:
                first = next(iter(self._tickets.values()))
                if first.expires > now and len(self._tickets) < self.limit:
                    break
                self._tickets.popitem(last=False)
            self._tickets[token] = _Ticket(client_key, _local_url(return_to), now + self.ttl,
                                           answer, secrets.randbits(128))
        return token

    def _get(self, token, client_key, *, consume=False):
        if not isinstance(token, str) or len(token) != 32:
            return None
        with self._lock:
            ticket = self._tickets.get(token)
            if ticket is None:
                return None
            if ticket.expires <= time.monotonic():
                del self._tickets[token]
                return None
            if ticket.client != client_key:
                return None
            if consume:
                del self._tickets[token]
            return ticket

    def destination(self, token, client_key):
        ticket = self._get(token, client_key)
        return ticket.target if ticket else None

    def image(self, token, client_key):
        ticket = self._get(token, client_key)
        return _image(ticket.answer, ticket.seed) if ticket else None

    def audio(self, token, client_key):
        ticket = self._get(token, client_key)
        return _audio(ticket.answer, ticket.seed) if ticket else None

    def verify(self, token, client_key, answer):
        ticket = self._get(token, client_key, consume=True)
        if ticket is None or not isinstance(answer, str) or len(answer) != DIGITS:
            return None
        answer = answer.translate(FULLWIDTH)
        if answer.isascii() and hmac.compare_digest(ticket.answer, answer):
            return ticket.target
        return None


def render_form(token, *, prefix="/__verify", retry_url="/__verify/", return_to="/", error=False):
    prefix = escape(_local_url(prefix, "/__verify").rstrip("/"), quote=True)
    retry = escape(_local_url(retry_url, "/__verify/"), quote=True)
    target = escape(_local_url(return_to), quote=True)
    token = escape(token, quote=True)
    notice = '<p class="error" role="alert">验证码有误或已过期，请输入下面的新验证码。</p>' if error else ""
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="same-origin">
<title>访问验证</title><style>
*{{box-sizing:border-box}}body{{margin:0;background:#f0f4f8;color:#192837;font:1rem/1.55 system-ui,sans-serif}}
main{{max-width:25rem;margin:clamp(1rem,9vh,5rem) auto;padding:1.5rem;border:1px solid #d6dfe8;border-radius:1rem;background:white}}
h1{{font-size:1.6rem;margin:0}}p{{margin:.5rem 0 1.2rem}}a,summary{{color:#154f80}}label{{display:block;margin-top:1rem;font-weight:600}}
.picture{{display:block;width:min(100%,18rem);height:auto;border:1px solid #aeb8c2;border-radius:.4rem}}
.choices{{display:flex;align-items:baseline;flex-wrap:wrap;gap:.5rem 1rem;margin:.5rem 0}}details{{max-width:100%}}summary{{cursor:pointer}}
audio{{display:block;max-width:100%;margin-top:.5rem}}input,button{{display:block;width:100%;height:2.9rem;padding:.4rem .7rem;font:inherit;border-radius:.4rem}}
input{{margin:.3rem 0 .9rem;border:1px solid #6b7b8b;font-size:1.2rem;letter-spacing:.2em}}
button{{border:0;background:#215a87;color:white;font-weight:600;cursor:pointer}}:focus-visible{{outline:3px solid #aa5900;outline-offset:2px}}.error{{color:#8c261a}}
@media(max-width:26rem){{main{{margin:1rem .75rem}}}}
</style></head><body><main><h1>访问验证</h1><p>输入图片中的六位数字即可继续访问。你也可以听语音输入。</p>
{notice}<form method="post" action="{prefix}/check">
<img class="picture" src="{prefix}/image/{token}" width="{WIDTH}" height="{HEIGHT}" alt="六位数字验证码">
<div class="choices"><a href="{retry}">换一张</a><details><summary>听语音验证码</summary><audio controls preload="none" aria-label="普通话数字验证码" src="{prefix}/audio/{token}"></audio></details></div>
<input type="hidden" name="token" value="{token}"><input type="hidden" name="next" value="{target}">
<label for="answer">验证码</label>
<input id="answer" name="answer" type="text" inputmode="numeric" pattern="[0-9０-９]{{6}}" maxlength="{DIGITS}" autocomplete="off" spellcheck="false" required>
<button type="submit">验证并继续</button></form></main></body></html>""".encode("utf-8")
