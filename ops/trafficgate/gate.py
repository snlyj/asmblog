"""Local Caddy authorization service. Public clients have no direct access to this port."""
import base64
import bisect
import hmac
import ipaddress
import json
import os
import secrets
import sqlite3
import stat
import sys
import threading
import time
from collections import OrderedDict
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from socketserver import ThreadingMixIn
from urllib.parse import parse_qs, quote, unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from challenge import ChallengeStore, render_form
from studio_mfa import PHONE_MAX_AGE, StudioMFA
from visitors import COOKIE_MAX_AGE, COOKIE_NAME, RegistryError, VisitorRegistry

PREFIX = "/__verify"
COOKIE = "__Host-asm_gate"
PHONE_COOKIE = "__Host-asm_studio_phone"
PASS_TTL = 2 * 3600
RISK_TTL = 15 * 60
SIGNAL_PATH = Path("/var/lib/asmblog-monitor-signal/signal.json")
CSP = ("default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; "
       "form-action 'self'; base-uri 'none'; frame-ancestors 'none'")


def availability_status():
    # The producer atomically replaces this small file. Do not follow symlinks or wait for a FIFO.
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        with os.fdopen(os.open(SIGNAL_PATH, flags), "rb") as stream:
            entry = os.fstat(stream.fileno())
            if not stat.S_ISREG(entry.st_mode) or not 0 < entry.st_size <= 512:
                return 503
            data = stream.read(513)
        if len(data) != entry.st_size:
            return 503
        state = json.loads(data)
    except (OSError, ValueError):
        return 503
    if not isinstance(state, dict):
        return 503
    checked, alarm = state.get("checked_at"), state.get("alarm_until")
    if type(checked) is not int or type(alarm) is not int:
        return 503
    now = int(time.time())
    return 204 if 0 <= now - checked <= 360 and alarm <= now else 503


def local_target(raw):
    if not raw or len(raw) > 4096 or not raw.isascii() or not raw.startswith("/"):
        return "/"
    decoded = unquote(raw)
    if decoded.startswith("//") or "\\" in decoded or any(ord(ch) < 32 or ord(ch) == 127 for ch in decoded):
        return "/"
    path = decoded.split("?", 1)[0].split("#", 1)[0]
    if any(part in (".", "..") for part in path.split("/")) or path.rstrip("/") == PREFIX or path.startswith(PREFIX + "/"):
        return "/"
    return raw.split("#", 1)[0]


class Networks:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()
        self.signature = None
        self.check_after = 0
        self.refresh()

    def refresh(self):
        st = self.path.stat()
        signature = (st.st_ino, st.st_mtime_ns, st.st_size)
        if signature == self.signature:
            return
        if not 0 < st.st_size <= 16 * 1024 * 1024:
            raise ValueError("invalid network list size")
        rows = {4: [], 6: []}
        with self.path.open(encoding="utf-8") as f:
            for line in f:
                prefix = line.partition("#")[0].strip()
                if prefix:
                    net = ipaddress.ip_network(prefix, strict=True)
                    if net.prefixlen == 0:
                        raise ValueError("invalid default route in network list")
                    rows[net.version].append((int(net.network_address), int(net.broadcast_address)))
        index = {}
        for version, pairs in rows.items():
            if not pairs:
                raise ValueError("missing address family")
            starts, ends = [], []
            for low, high in sorted(pairs):
                if ends and low <= ends[-1] + 1:
                    ends[-1] = max(high, ends[-1])
                else:
                    starts.append(low)
                    ends.append(high)
            index[version] = starts, ends
        self.index = index
        self.signature = signature
        self.check_after = time.monotonic() + 60

    def hosting(self, address):
        now = time.monotonic()
        if now >= self.check_after and self.lock.acquire(blocking=False):
            try:
                self.check_after = now + 60
                self.refresh()
            except (OSError, ValueError) as exc:
                print("Network refresh failed, retaining previous data:", type(exc).__name__, file=sys.stderr, flush=True)
            finally:
                self.lock.release()
        starts, ends = self.index[address.version]
        slot = bisect.bisect_right(starts, int(address)) - 1
        return slot >= 0 and int(address) <= ends[slot]


class Bucket:
    __slots__ = ("capacity", "rate", "tokens", "last")

    def __init__(self, capacity, interval, now):
        self.capacity = self.tokens = capacity
        self.rate = capacity / interval
        self.last = now

    def available(self, now):
        self.tokens = min(self.capacity, self.tokens + (now - self.last) * self.rate)
        self.last = now
        return self.tokens >= 1

    def take(self, now):
        if not self.available(now):
            return False
        self.tokens -= 1
        return True


class Visitor:
    __slots__ = ("last", "risk_until", "risk_start", "requests", "pages", "auth", "forms", "media", "submits", "hard")

    def __init__(self, now):
        self.last = now
        self.risk_until = self.risk_start = 0
        self.requests = Bucket(160, 40, now)
        self.pages = Bucket(36, 30, now)
        self.auth = Bucket(5, 60, now)
        self.forms = Bucket(12, 60, now)
        self.media = Bucket(48, 60, now)
        self.submits = Bucket(12, 120, now)
        self.hard = Bucket(320, 45, now)


class Gate:
    def __init__(self, networks, origin, registry=None, admin_secret="", studio_mfa=None):
        self.networks, self.origin = networks, origin
        self.registry = registry
        self.studio_mfa = studio_mfa
        self.admin_secret = (admin_secret.encode("ascii") if len(admin_secret) == 64
                             and all(c in "0123456789abcdef" for c in admin_secret) else None)
        self.secret = secrets.token_bytes(32)
        self.states = OrderedDict()
        self.lock = threading.Lock()
        self.challenges = ChallengeStore(limit=4096, ttl=180)
        # At most 120 + 12 * 180 = 2,280 tickets per lifetime, below store capacity.
        self.form_issues = Bucket(120, 10, time.monotonic())

    def visitor(self, key, now):
        # Called under lock. Preserve active risk flags when the table is full.
        while self.states and next(iter(self.states.values())).last < now - RISK_TTL - 60:
            self.states.popitem(last=False)
        row = self.states.get(key)
        if row is None:
            if len(self.states) >= 16000:
                return None
            row = self.states[key] = Visitor(now)
        else:
            self.states.move_to_end(key)
        row.last = now
        return row

    def identity(self, address, agent):
        data = address.packed + b"\0" + agent[:512].encode("utf-8", "replace")
        return hmac.digest(self.secret, data, "sha256").hex()

    def clearance(self, identity, issued):
        stamp = str(issued)
        sig = hmac.digest(self.secret, ("pass:" + identity + ":" + stamp).encode(), "sha256")
        return stamp + "." + base64.urlsafe_b64encode(sig).decode().rstrip("=")

    def verified_at(self, cookie, identity):
        if len(cookie) > 1024:
            return 0
        try:
            jar = SimpleCookie()
            jar.load(cookie)
            value = jar[COOKIE].value
            stamp = value.split(".", 1)[0]
            if len(stamp) != 13 or not stamp.isascii() or not stamp.isdecimal():
                return 0
            issued = int(stamp)
            now = time.time_ns() // 1_000_000
            if 0 <= now - issued < PASS_TTL * 1000 and hmac.compare_digest(value, self.clearance(identity, issued)):
                return issued
        except (KeyError, ValueError, CookieError, TypeError):
            pass
        return 0

    def check(self, address, method, uri, cookie, identity):
        hosting = self.networks.hosting(address)
        passed = self.verified_at(cookie, identity)
        path = urlsplit(local_target(uri)).path
        with self.lock:
            now = time.monotonic()
            row = self.visitor(address.packed, now)
            if row is None or not row.hard.take(now):
                return 429
            abnormal = not row.requests.take(now)
            if not path.startswith(("/uploads/", "/static/")):
                abnormal |= not row.pages.take(now)
            if method == "POST" and path.rstrip("/") in ("/api/studio/login", "/api/post/unlock"):
                abnormal |= not row.auth.take(now)
            if abnormal:
                if row.risk_until <= now:
                    row.risk_start = time.time_ns() // 1_000_000
                row.risk_until = now + RISK_TTL
            active = row.risk_until > now
            if (hosting or active) and (not passed or active and passed < row.risk_start):
                return 403
        return 204

    def challenge_budget(self, address, action):
        with self.lock:
            now = time.monotonic()
            if action == "forms" and not self.form_issues.available(now):
                return False
            row = self.visitor(address.packed, now)
            if row is None or not getattr(row, action).take(now):
                return False
            return action != "forms" or self.form_issues.take(now)


class Handler(BaseHTTPRequestHandler):
    server_version = "trafficgate"

    def log_message(self, *args):
        pass  # Caddy owns the redacted access log. Never log tokens, form bodies or IPs here.

    def reply(self, code, body=b"", content_type=None, **headers):
        self.send_response_only(code)
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", CSP)
        if content_type:
            self.send_header("Content-Type", content_type)
        if code != 204:
            self.send_header("Content-Length", str(len(body)))
        if self.visitor_cookie:
            # A successful forward_auth check only returns headers to Caddy.
            # On terminal replies the cookie goes to the browser alongside any
            # existing CAPTCHA Set-Cookie header.
            name = ("X-AsmBlog-Visitor-Set"
                    if code == 204 and self.path.partition("?")[0] == "/internal/check" else "Set-Cookie")
            self.send_header(name, self.visitor_cookie)
        for key, value in headers.items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)

    def error(self, status, message, **headers):
        self.reply(status, message.encode(), "text/plain; charset=utf-8", **headers)

    def json_reply(self, code, data, **headers):
        self.reply(code, json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
                   "application/json; charset=utf-8", **headers)

    def visitor_mark(self):
        cookie = self.headers.get("Cookie", "")
        if len(cookie) <= 1024:
            try:
                mark = SimpleCookie(cookie).get(COOKIE_NAME)
                if mark:
                    return mark.value
            except CookieError:
                pass

    def identify_visitor(self, address, create):
        registry = self.server.gate.registry
        if registry is None:
            return True
        try:
            # The first page issues a signed token. A later same-site request
            # carrying it confirms that this browser accepts the cookie, even
            # if the next request is a stylesheet or the Studio visitor list.
            visit = registry.visit(self.visitor_mark(), self.headers.get("User-Agent", "")[:512],
                                   create=create and not address.is_loopback, address=address)
        except RegistryError:
            self.error(503, "访客验证暂时不可用，请稍后再试。", **{"Retry-After": "30"})
            return False
        self.visitor_id = visit.visitor_id
        if visit.set_cookie and create:
            self.visitor_cookie = (f"{COOKIE_NAME}={visit.set_cookie}; Path=/; Max-Age={COOKIE_MAX_AGE}; "
                                   "Secure; HttpOnly; SameSite=Lax")
        if visit.banned_until:
            response = {"error": "此浏览器标记或网络来源已被永久封禁。"}
            if self.visitor_id:
                response["id"] = self.visitor_id
            self.json_reply(403, response)
            return False
        return True

    def trusted_proxy(self):
        secret = self.server.gate.admin_secret
        token = self.headers.get("X-AsmBlog-Visitors-Admin", "")
        return (self.client_address[0] == "127.0.0.1" and secret is not None
                and token.isascii() and hmac.compare_digest(token.encode("ascii"), secret))

    def password_result(self, route, address):
        # The application signals an actual password result to Caddy, which
        # forwards a bodyless GET. Session checks and throttle replies never
        # carry this signal, and the password is not passed here.
        if not self.trusted_proxy():
            return self.reply(404)
        if self.command != "GET":
            return self.reply(405, Allow="GET")
        purpose = self.headers.get("X-AsmBlog-Password-Scope")
        issuance = route.path == "/internal/studio-session"
        success = issuance or route.path == "/internal/password-success"
        if (route.query or purpose not in ("studio", "reader") or (success and purpose != "studio")
                or "Transfer-Encoding" in self.headers
                or self.headers.get("Content-Length", "0") != "0"):
            return self.reply(400)
        registry = self.server.gate.registry
        if registry is None:
            return self.reply(503)
        if issuance:
            mfa = self.server.gate.studio_mfa
            if mfa is None:
                return self.json_reply(503, {"error": "后台双重验证暂时不可用。"})
            try:
                status, retry = mfa.verify(self.headers.get("X-AsmBlog-Studio-Code"),
                                           self.headers.get("X-AsmBlog-Studio-Phone"))
            except sqlite3.Error:
                return self.json_reply(503, {"error": "后台双重验证暂时不可用。"})
            if status == 429:
                return self.reply(429, '{"error":"验证码尝试过多，请稍后再试。"}'.encode(),
                                  "application/json; charset=utf-8", **{"Retry-After": str(retry)})
            if status != 204:
                return self.json_reply(401, {"error": "双重验证码无效或已用过，请使用当前验证码。"})
        if not address.is_loopback:
            try:
                if success:
                    blocked = registry.clear_studio_failures(address, self.visitor_mark())
                else:
                    blocked = registry.record_failure(address, self.visitor_mark(), purpose)
                if blocked:
                    return self.json_reply(403, {"error": "此浏览器标记或网络来源已被永久封禁。"})
            except RegistryError:
                return self.reply(503)
        return self.reply(204)

    def studio_phone(self):
        if not self.trusted_proxy():
            return self.reply(404)
        if "?" in self.path:
            return self.json_reply(400, {"error": "此接口不接受查询参数。"})
        if self.command not in ("GET", "POST", "DELETE"):
            return self.json_reply(405, {"error": "请求方法无效。"}, Allow="GET, POST, DELETE")
        gate = self.server.gate
        if self.command != "GET" and (self.headers.get_all("Origin", []) != [gate.origin]
                                     or self.headers.get("Sec-Fetch-Site") == "cross-site"):
            return self.json_reply(403, {"error": "请在本站后台管理手机。"})
        mfa = gate.studio_mfa
        if mfa is None:
            return self.json_reply(503, {"error": "后台双重验证暂时不可用。"})
        token = self.headers.get("X-AsmBlog-Studio-Phone")
        try:
            if self.command == "GET":
                return self.json_reply(200, {"trusted": mfa.phone_status(token)})
            if self.command == "DELETE":
                mfa.forget_phone(token)
                token, age = "", 0
            else:
                status, retry, token = mfa.register_phone(self.headers.get("X-AsmBlog-Studio-Code"))
                if status == 429:
                    return self.json_reply(429, {"error": "验证码尝试过多，请稍后再试。"},
                                           **{"Retry-After": str(retry)})
                if status != 204:
                    return self.json_reply(401, {"error": "双重验证码无效或已用过，请使用当前验证码。"})
                age = PHONE_MAX_AGE
        except sqlite3.Error:
            return self.json_reply(503, {"error": "后台双重验证暂时不可用。"})
        cookie = f"{PHONE_COOKIE}={token}; Path=/; Max-Age={age}; Secure; HttpOnly; SameSite=Strict"
        return self.json_reply(200, {"trusted": bool(token)}, **{"Set-Cookie": cookie})

    def list_visitors(self, route, address):
        if not self.trusted_proxy():
            return self.reply(404)
        if self.command != "GET":
            return self.reply(405, Allow="GET")
        registry = self.server.gate.registry
        if registry is None:
            return self.reply(503)
        if not self.identify_visitor(address, False):
            return
        try:
            params = parse_qs(route.query, max_num_fields=2, strict_parsing=True, keep_blank_values=True)
            if params.keys() - {"offset", "id"} or any(len(items) != 1 for items in params.values()):
                raise ValueError
            offset = params.get("offset", ["0"])[0]
            if len(offset) > 8 or not offset.isascii() or not offset.isdecimal():
                raise ValueError
            result = registry.list_visitors(offset=int(offset), visitor_id=params.get("id", [None])[0],
                                            actor_id=self.visitor_id)
        except ValueError:
            return self.json_reply(400, {"error": "请求参数无效。"})
        except RegistryError:
            return self.json_reply(503, {"error": "访客记录暂时不可用。"})
        self.json_reply(200, result)

    def do_request(self):
        self.visitor_cookie = self.visitor_id = None
        if self.path == "/internal/availability":
            if self.client_address[0] != "127.0.0.1":
                return self.reply(404)
            if self.command not in ("GET", "HEAD"):
                return self.reply(405, Allow="GET, HEAD")
            return self.reply(availability_status())
        gate = self.server.gate
        try:
            address = ipaddress.ip_address(self.headers.get("X-AsmBlog-Client-IP", ""))
            if "%" in str(address):
                raise ValueError
            if address.version == 6 and address.ipv4_mapped:
                address = address.ipv4_mapped
        except ValueError:
            return self.error(503, "暂时无法确认来源，请稍后刷新。")
        identity = gate.identity(address, self.headers.get("User-Agent", ""))
        route = urlsplit(self.path)
        if route.path in ("/internal/password-failure", "/internal/password-success", "/internal/studio-session"):
            return self.password_result(route, address)
        if route.path == "/internal/studio-phone":
            return self.studio_phone()
        if route.path == "/internal/visitors/list":
            return self.list_visitors(route, address)
        if route.path == "/internal/check" and self.command == "GET":
            method = self.headers.get("X-Forwarded-Method", "").upper()
            uri = self.headers.get("X-Forwarded-Uri", "")
            if not method or not uri:
                return self.error(503, "验证服务暂时不可用。")
            status = gate.check(address, method, uri, self.headers.get("Cookie", ""), identity)
            # Subresources without a cookie must not create a visitor per image.
            path = urlsplit(local_target(uri)).path
            page = (method == "GET" and not path.startswith(("/api/", "/static/", "/uploads/", "/.well-known/"))
                    and "." not in path.rstrip("/").rsplit("/", 1)[-1])
            if not self.identify_visitor(address, page and status != 429):
                return
            if status == 204:
                return self.reply(204)
            if status == 429:
                return self.error(429, "请求过于频繁，请稍后再试。", **{"Retry-After": "30"})
            dest = local_target(uri) if method in ("GET", "HEAD") else "/"
            link = PREFIX + "/?next=" + quote(dest, safe="")
            nav = self.headers.get("Sec-Fetch-Mode") == "navigate" or "text/html" in self.headers.get("Accept", "").lower()
            if method in ("GET", "HEAD") and nav:
                return self.reply(303, Location=link)
            body = json.dumps({"error": "human_verification_required", "verify": link}).encode()
            return self.reply(403, body, "application/json", **{"Link": "<" + link + '>; rel="challenge"'})
        if route.path == PREFIX or route.path.startswith(PREFIX + "/"):
            form_or_submit = ((route.path.rstrip("/") == PREFIX and self.command == "GET") or
                              (route.path == PREFIX + "/check" and self.command == "POST"))
            if not self.identify_visitor(address, form_or_submit):
                return
        if route.path in (PREFIX, PREFIX + "/") and self.command in ("GET", "HEAD"):
            if self.command == "HEAD":
                return self.reply(200, content_type="text/html; charset=utf-8")
            try:
                target = local_target(parse_qs(route.query, max_num_fields=4).get("next", ["/"])[0])
            except ValueError:
                return self.error(400, "返回地址无效。")
            return self.form(address, identity, target)
        for prefix, fn, content_type in (("/image/", gate.challenges.image, "image/png"), ("/audio/", gate.challenges.audio, "audio/wav")):
            if route.path.startswith(PREFIX + prefix) and self.command in ("GET", "HEAD"):
                token = route.path[len(PREFIX + prefix):]
                if not gate.challenge_budget(address, "media"):
                    return self.error(429, "请稍后再试。", **{"Retry-After": "30"})
                data = fn(token, identity)
                if data is None:
                    return self.error(404, "验证已过期，请换一题。")
                return self.reply(200, data, content_type)
        if route.path == PREFIX + "/check" and self.command == "POST":
            if self.headers.get("Origin") != gate.origin or self.headers.get("Sec-Fetch-Site") == "cross-site":
                return self.error(403, "请在本站的验证页提交。")
            if self.headers.get_content_type() != "application/x-www-form-urlencoded":
                return self.error(415, "请使用验证表单。")
            if not gate.challenge_budget(address, "submits"):
                return self.error(429, "提交过于频繁，请稍后重试。", **{"Retry-After": "60"})
            try:
                length = int(self.headers.get("Content-Length", ""))
                if not 0 < length <= 16384:
                    return self.error(413, "请求过大或为空。")
                params = parse_qs(self.rfile.read(length).decode("ascii"), max_num_fields=3, strict_parsing=True)
                token, answer = params["token"], params["answer"]
                if len(token) != 1 or len(answer) != 1:
                    raise ValueError
            except (KeyError, ValueError):
                return self.error(400, "验证信息无效，请返回后换一题。")
            prior = gate.challenges.destination(token[0], identity)
            target = gate.challenges.verify(token[0], identity, answer[0])
            if target is None:
                return self.form(address, identity, local_target(prior or params.get("next", ["/"])[0]), error=True)
            stamp = time.time_ns() // 1_000_000
            cookie = f"{COOKIE}={gate.clearance(identity, stamp)}; Path=/; Max-Age={PASS_TTL}; Secure; HttpOnly; SameSite=Lax"
            return self.reply(303, Location=local_target(target), **{"Set-Cookie": cookie})
        self.error(405 if route.path == PREFIX + "/check" else 404, "请求无效。")

    def form(self, address, identity, target, error=False):
        if not self.server.gate.challenge_budget(address, "forms"):
            return self.error(429, "请求过于频繁，请稍后再试。", **{"Retry-After": "30"})
        token = self.server.gate.challenges.issue(identity, target)
        retry = PREFIX + "/?next=" + quote(target, safe="")
        body = render_form(token, prefix=PREFIX, retry_url=retry, return_to=target, error=error)
        self.reply(200, body, "text/html; charset=utf-8")

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_request


class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    request_queue_size = 128

    def __init__(self, addr, gate):
        self.slots = threading.BoundedSemaphore(40)
        self.gate = gate
        self.next_maintenance = time.monotonic() + 60
        super().__init__(addr, Handler)

    def service_actions(self):
        if self.gate.registry is not None and time.monotonic() >= self.next_maintenance:
            self.next_maintenance = time.monotonic() + 60
            try:
                self.gate.registry.maintenance()
            except RegistryError:
                print("Visitor registry maintenance unavailable", file=sys.stderr, flush=True)

    def process_request(self, request, client_address):
        request.settimeout(5)
        if not self.slots.acquire(blocking=False):
            try:
                request.sendall(b"HTTP/1.0 503 Service Unavailable\r\nCache-Control: no-store\r\nRetry-After: 2\r\nContent-Length: 0\r\n\r\n")
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        if not isinstance(sys.exception(), (ConnectionError, TimeoutError)):
            print("Unexpected traffic gate request error:", type(sys.exception()).__name__, file=sys.stderr, flush=True)


if __name__ == "__main__":
    origin = os.environ["ASMBLOG_ORIGIN"]
    if not origin.startswith("https://") or urlsplit(origin).path:
        raise ValueError("ASMBLOG_ORIGIN must be a bare HTTPS origin")
    state_dir = Path("/var/lib/asmblog-visitors")
    registry = VisitorRegistry(directory=state_dir)
    try:
        mfa = StudioMFA.from_credentials(os.environ["CREDENTIALS_DIRECTORY"], state_dir)
    except (KeyError, ValueError, OSError, sqlite3.Error):
        print("Studio MFA unavailable; refusing Studio sessions", file=sys.stderr, flush=True)
        mfa = None
    gate = Gate(Networks("/var/lib/asmblog-trafficgate/networks.txt"), origin, registry,
                os.environ.get("ASMBLOG_VISITOR_ADMIN", ""), mfa)
    Server(("127.0.0.1", 8091), gate).serve_forever()
