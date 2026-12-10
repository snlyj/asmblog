"""Unit-test the actual assembly rate limiter with a synthetic clock and no network."""
import ctypes
from hashlib import sha256
from http.cookies import SimpleCookie
from ipaddress import ip_address
from pathlib import Path
import subprocess
import tempfile


SRC = Path(__file__).resolve().parents[1] / "src"
SHIM = """
.include "defs.inc"
.include "login_limit.inc"
.include "browser_limit.inc"
.bss
fixture_req: .skip REQ_SIZE
fixture_now: .quad 0
fixture_token: .quad 0
.text
.global set_request, limited, failed, succeeded, source_key, __wrap_mono_sec
.global reader_limited, reader_failed
.global set_cookie, set_entropy, browser_failure, browser_check, browser_clear
set_request:
    mov [rip + fixture_req + REQ_PEER_IP], edi
    mov [rip + fixture_req + REQ_CLIENT_IP_PTR], rsi
    mov [rip + fixture_req + REQ_CLIENT_IP_LEN], rdx
    mov [rip + fixture_now], rcx
    ret
limited:   lea rdi, [rip + fixture_req]; jmp studio_login_limited
failed:    lea rdi, [rip + fixture_req]; jmp studio_login_failed
succeeded: lea rdi, [rip + fixture_req]; jmp studio_login_succeeded
reader_limited: lea rdi, [rip + fixture_req]; jmp reader_unlock_limited
reader_failed:  lea rdi, [rip + fixture_req]; jmp reader_unlock_failed
set_cookie:
    mov [rip + fixture_req + REQ_COOKIE_PTR], rdi
    mov [rip + fixture_req + REQ_COOKIE_LEN], rsi
    mov qword ptr [rip + fixture_req + REQ_HTTPS], 1
    ret
set_entropy:
    mov [rip + fixture_token], rdi
    ret
random_token:
    mov rsi, [rip + fixture_token]
    xor eax, eax
    test rsi, rsi
    jz 1f
    mov ecx, 64
    rep movsb
    mov eax, 1
1:  ret
should_set_secure_cookie:
    mov rax, [rdi + REQ_HTTPS]
    ret
browser_failure:
    push rsi                     # pointer for returned header
    mov esi, edi
    lea rdi, [rip + fixture_req]
    call browser_login_failed
    pop rcx
    mov [rcx], rdx
    ret
browser_check:
    mov esi, edi
    lea rdi, [rip + fixture_req]
    jmp browser_login_limited
browser_clear:
    mov esi, edi
    lea rdi, [rip + fixture_req]
    jmp browser_login_clear
source_key:
    mov rsi, rdi
    lea rdi, [rip + fixture_req]
    jmp login_source_key
__wrap_mono_sec:
    mov rax, [rip + fixture_now]
    ret
"""


def check(directory):
    shim = directory / "fixture.s"
    shim.write_text(SHIM)
    objs = []
    for src in [shim, SRC / "config.s", SRC / "mem.s", SRC / "markdown.s", SRC / "syscall.s",
                SRC / "http.s", SRC / "sha256.s"]:
        obj = directory / (src.stem + ".o")
        subprocess.run(["as", "--64", "-I", SRC, "-o", obj, src], check=True)
        objs.append(obj)
    libpath = directory / "fixture.so"
    subprocess.run(["cc", "-std=c11", "-fPIC", "-shared", "-Wl,-Bsymbolic,-z,defs,-z,noexecstack",
                    "-Wl,--wrap=mono_sec", "-o", libpath, *objs, SRC / "password.c", "-largon2"], check=True)
    lib = ctypes.CDLL(str(libpath))
    lib.set_request.argtypes = [ctypes.c_uint32, ctypes.c_char_p,
                                ctypes.c_size_t, ctypes.c_uint64]

    def source(address, now=100, peer="127.0.0.1"):
        # Keep the bytes backing the simulated HTTP header alive between calls.
        source.buffer = address.encode()
        lib.set_request(int.from_bytes(ip_address(peer).packed, "little"),
                        source.buffer, len(source.buffer), now)
        key = ctypes.create_string_buffer(16)
        lib.source_key(key)
        return ip_address(key.raw)

    for address in ("2001:db8::1", "::", "::1", "2001:db8::",
                    "2001:db8:1:2:3:4:5:6", "::ffff:192.0.2.7"):
        assert source(address) == ip_address(address)
    assert source("192.0.2.7").ipv4_mapped == ip_address("192.0.2.7")
    assert source("2001:db8::1", peer="192.0.2.4").ipv4_mapped == ip_address("192.0.2.4")
    for invalid in ("", "unknown", "2001::1::2", "1:2", "2001:db8::1:"):
        assert source(invalid).ipv4_mapped == ip_address("127.0.0.1")

    source("2001:db8::1")
    assert [lib.failed() for _ in range(5)] == [0, 0, 0, 0, 900]
    assert lib.limited() == 900
    source("2001:0DB8:0:0:0:0:0:1", 159)
    assert lib.limited() == 841
    source("2001:db8::2", 159)
    assert not lib.limited()
    assert not lib.reader_limited()
    assert [lib.reader_failed() for _ in range(5)] == [0, 0, 0, 0, 900]
    assert not lib.limited()
    assert lib.reader_limited()
    source("2001:db8::1", 159)
    assert not lib.reader_limited()
    assert lib.limited() == 841
    source("2001:db8::1", 999)
    assert lib.limited() == 1
    source("2001:db8::1", 1000)
    assert not lib.limited()
    assert [lib.failed() for _ in range(4)] == [0]*4
    lib.succeeded()
    assert not lib.failed()

    # One bounded window per record; saturation preserves existing locks.
    source("192.0.2.1", 1200)
    for _ in range(5):
        lib.failed()
    for n in range(255):
        source(f"2001:db8:1::{n:x}", 1200)
        assert not lib.failed()
    source("198.51.100.1", 1200)
    assert lib.limited()
    source("192.0.2.1", 1200)
    assert lib.limited()
    source("198.51.100.1", 1260)
    assert not lib.limited()
    source("192.0.2.1", 1260)
    assert lib.limited()

    check_browsers(lib, source)


def check_browsers(lib, source):
    lib.set_cookie.argtypes = [ctypes.c_char_p, ctypes.c_size_t]
    lib.set_entropy.argtypes = [ctypes.c_char_p]
    lib.browser_failure.argtypes = [ctypes.c_int, ctypes.POINTER(ctypes.c_char_p)]
    studio, reader = 0, 1
    cookie_names = ("asmblog_try_s", "asmblog_try_r")
    next_token = 0

    def cookie(value=b""):
        cookie.buffer = value
        lib.set_cookie(value, len(value))

    def failure(kind):
        nonlocal next_token
        next_token += 1
        token = sha256(f"fixture-{next_token}".encode()).hexdigest().encode()
        lib.set_entropy(token)
        header = ctypes.c_char_p()
        try:
            wait = lib.browser_failure(kind, ctypes.byref(header))
        finally:
            lib.set_entropy(None)
        if not header.value:
            return wait, None
        lines = header.value.decode("ascii").strip().split("\r\n")
        assert "Cache-Control: no-store" in lines
        jar = SimpleCookie()
        value, = [line.removeprefix("Set-Cookie: ") for line in lines if line.startswith("Set-Cookie: ")]
        jar.load(value)
        name = cookie_names[kind]
        assert list(jar) == [name]
        morsel = jar[name]
        assert len(morsel.value) == 32 and all(c in "0123456789abcdef" for c in morsel.value)
        assert morsel["secure"] and morsel["httponly"] and morsel["samesite"].lower() == "strict"
        assert not morsel["domain"] and morsel["path"] == ("/api/studio", "/api/post")[kind]
        assert 900 <= int(morsel["max-age"]) <= 960
        return wait, f"{name}={morsel.value}".encode()

    source("192.0.2.3", 3000)
    cookie()
    assert not lib.browser_check(studio)
    wait, tag = failure(studio)
    assert wait == 0 and tag
    cookie(tag)
    assert not lib.reader_limited()
    source("198.51.100.8", 3059)
    assert [lib.failed() for _ in range(4)] == [0, 0, 0, 900]
    source("203.0.113.2", 3060)
    assert lib.limited() == 899 and not lib.reader_limited()
    cookie()  # A different browser at the new address has no failures.
    assert not lib.limited()
    source("192.0.2.17", 3100)
    assert [lib.failed() for _ in range(5)] == [0, 0, 0, 0, 900]  # no cookie, IP still works
    source("203.0.113.2", 3959)
    cookie(tag)
    assert not lib.limited()

    # A normal successful author authentication clears the inactive penalty.
    source("192.0.2.3", 4100)
    cookie()
    _, tag = failure(studio)
    cookie(tag)
    assert failure(studio) == (0, None)
    lib.succeeded()
    wait, replacement = failure(studio)
    assert wait == 0 and replacement and replacement != tag
    cookie(replacement)
    wait, reader_tag = failure(reader)
    assert wait == 0 and reader_tag
    cookie(reader_tag)
    assert failure(reader) == (0, None)

    # A short window that never crossed the threshold expires on its own.
    source("192.0.2.3", 4160)
    cookie(reader_tag)
    wait, fresh = failure(reader)
    assert wait == 0 and fresh and fresh != reader_tag

    # Limit storage per purpose and preserve active bans when that table fills.
    source("192.0.2.3", 5000)
    cookie(b"asmblog_try_s=00000000000000000000000000000000")
    wait, known = failure(studio)
    assert wait == 0 and known and not known.endswith(b"0" * 32)
    cookie(known)
    assert [failure(studio)[0] for _ in range(4)] == [0, 0, 0, 900]
    cookie()
    for _ in range(255):
        wait, tag = failure(studio)
        assert wait == 0 and tag
    assert failure(studio) == (0, None)
    assert failure(reader)[1]  # the full author table does not consume reader slots
    cookie(known)
    assert lib.browser_check(studio) == 900
    source("192.0.2.3", 5060)
    assert lib.browser_check(studio) == 840
    cookie()
    assert failure(studio)[1]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        check(Path(tmp))
    print("[PASS] IP and browser cooldowns, isolated purposes, cookie scope, expiry and bounded capacity")
