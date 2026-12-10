#!/usr/bin/python3 -I
"""One-time Studio phone enrollment from the owner's local Linux console."""
import base64
import contextlib
import ctypes
import fcntl
import grp
import hashlib
import hmac
import os
from pathlib import Path
import re
import resource
import runpy
import secrets
import signal
import stat
import subprocess
import sys
import tempfile
import termios
import time


MARKER = Path("/run/asmblog-phone-enroll")
COPY_ROOT = Path("/run/asmblog-phone-copy")
SEED = Path("/etc/asmblog-watch/studio-totp")
UNIT = "asmblog-trafficgate.service"
PASSWORD_HELPER = Path("/usr/local/lib/asmblog-owner/phone-studio-access.py")
WINDOW = 30 * 60
INTERRUPTS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT, signal.SIGTSTP)
CLEAR = "\x1b[0m\x1b[2J\x1b[3J\x1b[H"


class EnrollmentError(Exception):
    pass


def require_console():
    if os.getuid() != 0 or os.geteuid() != 0 or any(
        name in os.environ for name in ("SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT")
    ):
        raise EnrollmentError("Use the local root login on tty1.")
    device = os.stat("/dev/tty1").st_rdev
    if (not all(os.isatty(fd) and os.fstat(fd).st_rdev == device for fd in (0, 1, 2))
            or os.tcgetpgrp(0) != os.getpgrp()):
        raise EnrollmentError("Use the foreground of tty1 with all streams attached.")


def check_window(marker_fd):
    info = os.fstat(marker_fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1
            or stat.S_IMODE(info.st_mode) != 0o600 or not os.path.samestat(info, MARKER.lstat())):
        raise EnrollmentError("The enrollment window is unavailable.")
    age = time.time() - info.st_mtime
    if not 0 <= age < WINDOW:
        raise EnrollmentError("The enrollment window has expired.")
    return WINDOW - age


def valid_code(key, code, now):
    if not re.fullmatch("[0-9]{6}", code):
        return False
    step = int(now) // 30
    for counter in range(max(0, step - 1), step + 2):
        digest = hmac.digest(key, counter.to_bytes(8, "big"), "sha1")
        offset = digest[-1] & 15
        value = int.from_bytes(digest[offset:offset + 4], "big") & 0x7fffffff
        if hmac.compare_digest(f"{value % 1_000_000:06d}", code):
            return True
    return False


def phone_qr(encoded):
    # The virtual console can be much wider than the portion visible on a phone.
    # A short account label keeps the 160-bit seed and a four-module quiet zone
    # inside 37 columns. The URI defaults to SHA-1, six digits and 30 seconds.
    uri = b"otpauth://totp/Blog?secret=" + encoded
    try:
        result = subprocess.run(
            ("/usr/bin/qrencode", "-t", "UTF8", "-v", "3", "-m", "4", "-l", "L", "-o", "-"),
            input=uri, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={"LC_ALL": "C"}, timeout=5, check=True,
        )
        rows = result.stdout.decode("utf-8").splitlines()
        if len(rows) == 19 and all(re.fullmatch(r"[ \u2580\u2584\u2588]{37}", row) for row in rows):
            "\u2580\u2584\u2588".encode(sys.stdout.encoding or "ascii")
            return ["\x1b[0;1;37;40m" + row + "\x1b[0m" for row in rows]
    except (OSError, subprocess.SubprocessError, UnicodeError):
        pass
    return []


def prompt_quick(key, encoded, groups):
    qr = phone_qr(encoded)
    attempts = 3
    mismatch = ""
    while attempts:
        require_console()
        print(CLEAR, end="")
        notice = mismatch or "Scan to replace your Studio pairing."
        prompt = "6-digit code / M for key / Enter: "
        if qr:
            columns, lines = os.get_terminal_size(1)
            width = len(re.sub(r"\x1b\[[0-9;]*m", "", qr[0]))
            if columns < max(width, len(notice), len(prompt)) or lines < len(qr) + 2:
                qr = []
        if qr:
            print(notice)
            print("\n".join(qr))
        else:
            print(mismatch or "A valid code replaces the old pairing.")
            print("Add a time-based key named AsmBlog Studio.")
            print("Use SHA-1, 6 digits, 30 seconds. Enter the key without spaces.")
            print(groups)
            prompt = "6-digit code (hidden), or Enter to cancel: "
        code = input(prompt)
        if not code:
            raise EnrollmentError("Enrollment canceled.")
        if qr and code.strip().lower() == "m":
            qr = []
            continue
        if valid_code(key, code, time.time()):
            return encoded
        attempts -= 1
        mismatch = f"Try a fresh code. Attempts left: {attempts}."
    raise EnrollmentError("Phone code did not match. Enrollment canceled.")


def remove_copy_packet(directory_fd, name, staged_fd):
    with contextlib.suppress(FileNotFoundError):
        published = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        if os.path.samestat(published, os.fstat(staged_fd)):
            os.unlink(name, dir_fd=directory_fd)


@contextlib.contextmanager
def copy_packet(encoded):
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        caddy_gid = grp.getgrnam("caddy").gr_gid
    except (ImportError, KeyError):
        raise EnrollmentError("Phone copy is unavailable on this host.") from None

    dir_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with contextlib.ExitStack() as cleanup:
        root_fd = os.open(COPY_ROOT, dir_flags)
        cleanup.callback(os.close, root_fd)
        root = os.fstat(root_fd)
        if root.st_uid != 0 or root.st_mode & 0o022:
            raise EnrollmentError("The phone copy directory has unexpected permissions.")
        public_fd = os.open("public", dir_flags, dir_fd=root_fd)
        cleanup.callback(os.close, public_fd)
        directory = os.fstat(public_fd)
        if (directory.st_uid != 0 or directory.st_gid != caddy_gid
                or stat.S_IMODE(directory.st_mode) != 0o750):
            raise EnrollmentError("The phone packet directory has unexpected permissions.")
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open("transport.key", flags, dir_fd=root_fd), "rb") as stream:
            info = os.fstat(stream.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_gid != 0
                    or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600):
                raise EnrollmentError("The phone transport key has unexpected permissions.")
            transport = stream.read(33)
        if len(transport) != 32:
            raise EnrollmentError("The phone transport key is unavailable.")

        digits = f"{secrets.randbelow(10**12):012d}"
        derived = hashlib.pbkdf2_hmac("sha256", digits.encode("ascii"), transport, 600_000, dklen=64)
        name = derived[:32].hex() + ".bin"
        nonce = secrets.token_bytes(12)
        ciphertext = AESGCM(derived[32:]).encrypt(nonce, encoded, b"AsmBlog phone pairing v1")
        # Block console signals while publishing/registering cleanup and while
        # removing the packet. The full enrollment timer still covers the prompt.
        guarded = (*INTERRUPTS, signal.SIGALRM)
        previous_mask = signal.pthread_sigmask(signal.SIG_BLOCK, guarded)
        cleanup.callback(signal.pthread_sigmask, signal.SIG_SETMASK, previous_mask)
        staged = cleanup.enter_context(tempfile.NamedTemporaryFile(dir=COPY_ROOT, prefix=".packet-"))
        staged.write(nonce + ciphertext)
        staged.flush()
        os.fchown(staged.fileno(), 0, caddy_gid)
        os.fchmod(staged.fileno(), 0o640)
        # link() publishes the complete packet and preserves any existing name.
        os.link(staged.name, name, dst_dir_fd=public_fd, follow_symlinks=False)
        cleanup.callback(remove_copy_packet, public_fd, name, staged.fileno())
        try:
            signal.pthread_sigmask(signal.SIG_SETMASK, previous_mask)
            yield digits
        finally:
            signal.pthread_sigmask(signal.SIG_BLOCK, guarded)


def prompt_copy(key, encoded):
    with copy_packet(encoded) as digits:
        print("Open the pairing link on your phone and enter this private pickup number.")
        print(" ".join(digits[i:i + 4] for i in range(0, 12, 4)), flush=True)
        for attempt in range(3):
            require_console()
            code = input("Enter your authenticator's 6-digit code here (hidden), or Enter to cancel: ")
            if not code:
                raise EnrollmentError("Enrollment canceled.")
            if valid_code(key, code, time.time()):
                return encoded
            if attempt < 2:
                print("Try a fresh authenticator code.")
        raise EnrollmentError("Phone code did not match. Enrollment canceled.")


def prompt_phone(quick=False, copy=False):
    # Linux virtual terminals may ignore alternate-screen mode. Clear the
    # visible screen and scrollback explicitly on entry and on every exit.
    settings = termios.tcgetattr(0)
    hidden = settings.copy()
    hidden[3] = (hidden[3] | termios.ICANON) & ~(termios.ECHO | termios.ECHONL)
    try:
        print("\x1b[?1049h" + CLEAR, end="", flush=True)
        if not (quick or copy):
            print("Continuing will replace the Studio authenticator. The old Windows pairing")
            print("and every phone using the old key will stop working after activation.")
            if input("Type REPLACE to continue, or press Enter to cancel: ") != "REPLACE":
                raise EnrollmentError("Enrollment canceled.")
        require_console()
        key = secrets.token_bytes(20)
        encoded = base64.b32encode(key)
        termios.tcsetattr(0, termios.TCSAFLUSH, hidden)
        if copy:
            return prompt_copy(key, encoded)
        groups = " ".join(encoded[i:i + 4].decode("ascii") for i in range(0, len(encoded), 4))
        if quick:
            return prompt_quick(key, encoded, groups)
        print("In your phone authenticator, add a time-based key named AsmBlog Studio.")
        print("Use SHA-1, 6 digits, 30 seconds. Enter the key without spaces.")
        print(groups, flush=True)
        code = input("Enter the 6-digit phone code (hidden), or press Enter to cancel: ")
        if not valid_code(key, code, time.time()):
            raise EnrollmentError("Phone code did not match or enrollment was canceled.")
        return encoded
    finally:
        try:
            print(CLEAR + "\x1b[?1049l", end="", flush=True)
        finally:
            termios.tcsetattr(0, termios.TCSAFLUSH, settings)


def command(*args):
    return subprocess.run(
        args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"},
        timeout=25, check=True, text=True,
    ).stdout.strip()


def gate_instance():
    output = command("systemctl", "show", UNIT, "-p", "ActiveState", "-p", "MainPID", "-p", "InvocationID")
    fields = dict(line.split("=", 1) for line in output.splitlines())
    invocation = fields.get("InvocationID", "")
    pid = fields.get("MainPID", "")
    if fields.get("ActiveState") != "active" or not re.fullmatch("[0-9a-f]{32}", invocation) or not (
        pid.isdigit() and int(pid) > 1
    ):
        raise EnrollmentError("The traffic gate is not active.")
    return invocation, int(pid)


def restart_and_check(previous, encoded=None):
    command("systemctl", "restart", UNIT)
    invocation, pid = gate_instance()
    if invocation == previous:
        raise EnrollmentError("The traffic gate did not restart.")
    # The gate initializes MFA before binding. Confirm that this exact process
    # has the only listener on the gate port, bound to IPv4 loopback.
    deadline = time.monotonic() + 12
    while True:
        rows = command("ss", "-H", "-ltnp", "sport = :8091").splitlines()
        if len(rows) == 1 and len(rows[0].split()) >= 6 and (
            rows[0].split()[3] == "127.0.0.1:8091" and f"pid={pid}," in rows[0]
        ):
            break
        if time.monotonic() >= deadline:
            raise EnrollmentError("The loopback traffic gate did not become ready.")
        time.sleep(0.2)
    if encoded is not None:
        # The copy can live in the unit's private mount namespace. This read
        # only runs for the new invocation after installing the fresh key.
        credential = Path(f"/proc/{pid}/root/run/credentials/{UNIT}/studio-totp")
        with credential.open("rb") as stream:
            if not hmac.compare_digest(stream.read(34), encoded + b"\n"):
                raise EnrollmentError("The new traffic gate credential did not match.")
    command("journalctl", "--sync")
    failure = "Studio MFA unavailable; refusing Studio sessions"
    messages = command("journalctl", "--quiet", "--no-pager", "-o", "cat", "-n", "1",
                       f"_SYSTEMD_INVOCATION_ID={invocation}", f"MESSAGE={failure}")
    if failure in messages.splitlines():
        raise EnrollmentError("Studio verification did not initialize.")
    if gate_instance() != (invocation, pid):
        raise EnrollmentError("The traffic gate restarted during verification.")


def activate(encoded, marker_fd):
    check_window(marker_fd)
    previous, _ = gate_instance()
    directory = SEED.parent.stat()
    old = SEED.lstat()
    if (not stat.S_ISDIR(directory.st_mode) or directory.st_uid != 0 or directory.st_mode & 0o022
            or not stat.S_ISREG(old.st_mode) or old.st_uid != 0 or old.st_nlink != 1
            or stat.S_IMODE(old.st_mode) not in (0o400, 0o600)):
        raise EnrollmentError("The Studio credential path has unexpected permissions.")
    backup = SEED.with_name(".studio-totp.phone-rollback")
    with contextlib.ExitStack() as cleanup:
        directory_fd = os.open(SEED.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
        cleanup.callback(os.close, directory_fd)
        fcntl.flock(directory_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fd, name = tempfile.mkstemp(dir=SEED.parent, prefix=".studio-totp.phone-new-")
        staged = Path(name)
        cleanup.callback(staged.unlink, missing_ok=True)
        with os.fdopen(fd, "wb") as stream:
            os.fchown(fd, old.st_uid, old.st_gid)
            os.fchmod(fd, stat.S_IMODE(old.st_mode))
            stream.write(encoded + b"\n")
            stream.flush()
            os.fsync(fd)
        os.link(SEED, backup, follow_symlinks=False)
        installed = False
        try:
            os.fsync(directory_fd)
            check_window(marker_fd)
            os.replace(staged, SEED)
            installed = True
            os.fsync(directory_fd)
            restart_and_check(previous, encoded)
            check_window(marker_fd)
            MARKER.unlink()
        except Exception:
            if installed:
                try:
                    os.replace(backup, SEED)
                    os.fsync(directory_fd)
                    restart_and_check(None)
                except Exception:
                    raise EnrollmentError("Recovery needs root attention. Check the Studio credential and gate.") from None
                raise EnrollmentError("Activation failed. The previous credential file was restored and the gate is running.") from None
            backup.unlink()
            raise
        try:
            backup.unlink()
            os.fsync(directory_fd)
        except OSError:
            raise EnrollmentError("Phone pairing is active. Root must check the old credential file cleanup.") from None


def interrupt(signum, frame):
    raise EnrollmentError("Enrollment timed out or was interrupted.")


def optional_password_change():
    try:
        require_console()
        parent = PASSWORD_HELPER.parent.lstat()
        helper = PASSWORD_HELPER.lstat()
        if (not stat.S_ISDIR(parent.st_mode) or not stat.S_ISREG(helper.st_mode)
                or any(info.st_uid != 0 or info.st_mode & 0o022 for info in (parent, helper))):
            raise EnrollmentError("Invalid local helper.")
        # The companion prompts for the owner's choice and reports its result.
        if runpy.run_path(str(PASSWORD_HELPER))["after_pairing"]() == 0:
            return
    except (Exception, KeyboardInterrupt):
        pass
    print("The optional password step did not finish. Phone pairing remains active.")


def main():
    require_console()
    quick = sys.argv[1:] == ["replace"]
    copy = sys.argv[1:] == ["copy"]
    if len(sys.argv) != 1 and not (quick or copy):
        raise EnrollmentError("Use no arguments, 'replace', or 'copy' to start phone pairing.")
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) != 0:  # Linux PR_SET_DUMPABLE
        raise EnrollmentError("Unable to disable process dumps.")
    original = {sig: signal.getsignal(sig) for sig in INTERRUPTS}
    for sig in (*INTERRUPTS, signal.SIGALRM):
        signal.signal(sig, interrupt)
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(MARKER, flags), "rb") as marker:
        fcntl.flock(marker, fcntl.LOCK_EX | fcntl.LOCK_NB)
        remaining = check_window(marker.fileno())
        signal.setitimer(signal.ITIMER_REAL, min(remaining, 900 if quick or copy else 300))
        try:
            encoded = prompt_phone(quick, copy)
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
        require_console()
        # Once the confirmed transaction starts, a disconnected terminal or
        # Ctrl-C must allow either activation or rollback to finish.
        for sig in INTERRUPTS:
            signal.signal(sig, signal.SIG_IGN)
        activate(encoded, marker.fileno())
    del encoded
    for sig, handler in original.items():
        signal.signal(sig, handler)
    print("Phone pairing active. Use the next phone code for normal Studio login.", flush=True)
    optional_password_change()


if __name__ == "__main__":
    try:
        main()
    except EnrollmentError as error:
        sys.exit(str(error))
    except (OSError, EOFError, subprocess.SubprocessError):
        sys.exit("Enrollment could not finish. Check the enrollment window and service status.")
