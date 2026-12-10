"""Owner console follow-up. The protected pairing launcher calls after_pairing()
only after a successful phone enrollment. This module has no standalone CLI.
"""
import contextlib
import getpass
import os
import pwd
import re
import runpy
import secrets
import signal
import stat
import subprocess
import time
import warnings


# Pin the public HTTPS origin in this root-owned module at installation.
ORIGIN = ""  # e.g. https://blog.example.org
UNIT = "asmblog.service"
CONFIG = "config.ini"
LIMIT = 16383  # Number of bytes the assembly config loader actually reads.
PATH_LINE = re.compile(rb"^[ \t\r]*studio_path[ \t\r]*=([^\n]*)$", re.I | re.M)
PASS_LINE = re.compile(rb"^([ \t\r]*studio_pass_sha256[ \t\r]*=[ \t]*)([^\n]*?)([ \t\r]*)$",
                       re.I | re.M)
HASH_OUTPUT = re.compile(rb"studio_pass_sha256 = (s256:\$argon2id\$v=19\$m=19456,t=2,p=1\$"
                         rb"[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43})\n")
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}


class ResetError(Exception):
    pass


def local_console():
    if os.getuid() != 0 or os.geteuid() != 0 or any(
        key in os.environ for key in ("SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT")
    ):
        return False
    device = os.stat("/dev/tty1").st_rdev
    return (all(os.isatty(fd) and os.fstat(fd).st_rdev == device for fd in (0, 1, 2))
            and os.tcgetpgrp(0) == os.getpgrp())


def owner_url(data):
    # The app uses the last valid studio_path, or this built-in default.
    path = b"/studio"
    for field in PATH_LINE.finditer(data):
        value = field[1].strip(b" \t\r")
        if len(value) <= 64 and re.fullmatch(rb"/[A-Za-z0-9_-]+/?", value):
            path = value.rstrip(b"/")
    return ORIGIN + path.decode("ascii")


def prompt_hash():
    while True:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)  # Never fall back to visible input.
            password = getpass.getpass("New Studio password (hidden, Enter to cancel): ").encode("utf-8")
            if not password:
                return None
            if not 12 <= len(password) <= 255 or any(c < 32 or c == 127 for c in password):
                print("Use 12 to 255 UTF-8 bytes with no control characters.")
                continue
            confirmation = getpass.getpass("Repeat the new Studio password (hidden): ").encode("utf-8")
        if secrets.compare_digest(password, confirmation):
            break
        print("The entries did not match. Try again, or press Enter to cancel.")
    result = subprocess.run(["/usr/local/bin/asmblog", "hash-pass"], input=password, env=ENV,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=10)
    match = HASH_OUTPUT.fullmatch(result.stdout)
    if not match:
        raise ResetError("Could not create a supported password verifier.")
    return match[1]


def updated_config(data, verifier):
    fields = list(PASS_LINE.finditer(data))
    if not fields:
        raise ResetError("The Studio password setting is missing.")
    # Update the effective (last) setting, preserving all other bytes.
    start, end = fields[-1].span(2)
    updated = data[:start] + verifier + data[end:]
    if len(updated) > LIMIT:
        raise ResetError("The updated configuration exceeds the application limit.")
    return updated


@contextlib.contextmanager
def site_directory(account):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with contextlib.ExitStack() as cleanup:
        directory = os.open("/", flags)
        cleanup.callback(os.close, directory)
        for component in ("home", "ubuntu", "asmblog", "site"):
            directory = os.open(component, flags, dir_fd=directory)
            cleanup.callback(os.close, directory)
        entry = os.fstat(directory)
        if (entry.st_uid != pwd.getpwnam("ubuntu").pw_uid or entry.st_gid != account.pw_gid
                or entry.st_mode & 0o002):
            raise ResetError("Unexpected site directory ownership or permissions.")
        yield directory


@contextlib.contextmanager
def as_author(account):
    # Only systemd control needs root. Operate on the pinned site as the service user.
    gid, groups = os.getegid(), os.getgroups()
    try:
        os.setgroups([])
        os.setegid(account.pw_gid)
        os.seteuid(account.pw_uid)
        yield
    finally:
        os.seteuid(0)
        os.setegid(gid)
        os.setgroups(groups)


def file_version(entry):
    return entry.st_dev, entry.st_ino, entry.st_ctime_ns


def read_config(directory):
    fd = os.open(CONFIG, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, "rb") as stream:
        entry = os.fstat(fd)
        if (not stat.S_ISREG(entry.st_mode) or entry.st_nlink != 1 or not 0 < entry.st_size <= LIMIT
                or (entry.st_uid, entry.st_gid) != (os.geteuid(), os.getegid())
                or stat.S_IMODE(entry.st_mode) not in (0o600, 0o640)):
            raise ResetError("Unexpected configuration file or permissions.")
        data = stream.read(LIMIT + 1)
        attrs = {name: os.getxattr(fd, name) for name in os.listxattr(fd)}
        if len(data) != entry.st_size or file_version(entry) != file_version(os.fstat(fd)):
            raise ResetError("The configuration changed during the operation.")
    return entry, attrs, data


def replace_config(directory, previous, attrs, data):
    name = ".studio-reset-" + secrets.token_hex(16)
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            if (os.fstat(fd).st_uid, os.fstat(fd).st_gid) != (previous.st_uid, previous.st_gid):
                raise ResetError("Unexpected staged configuration ownership.")
            os.fchmod(fd, stat.S_IMODE(previous.st_mode))
            inherited = {key: os.getxattr(fd, key) for key in os.listxattr(fd)}
            for key in inherited.keys() - attrs.keys():
                os.removexattr(fd, key)
            for key, value in attrs.items():
                if inherited.get(key) != value:
                    os.setxattr(fd, key, value)
            os.fsync(fd)
            current = os.stat(CONFIG, dir_fd=directory, follow_symlinks=False)
            staged = os.stat(name, dir_fd=directory, follow_symlinks=False)
            if file_version(current) != file_version(previous) or not os.path.samestat(staged, os.fstat(fd)):
                raise ResetError("The configuration changed during the operation.")
            os.replace(name, CONFIG, src_dir_fd=directory, dst_dir_fd=directory)
            os.fsync(directory)
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(name, dir_fd=directory)


def unit(action):
    subprocess.run(["/usr/bin/systemctl", "--quiet", action, UNIT], env=ENV, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=45)


def healthy(check_homepage):
    for _ in range(3):
        unit("is-active")
        if check_homepage(ORIGIN) is None:
            return
        time.sleep(0.3)
    raise ResetError("The local HTTPS homepage check failed.")


def reset_password(directory, account, verifier):
    check_homepage = runpy.run_path("/usr/local/lib/asmblog-health/check.py")["check_homepage"]
    healthy(check_homepage)
    original = candidate = None
    # Once author writes stop, a terminal disconnect must allow restart or rollback to finish.
    with contextlib.ExitStack() as guards:
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT, signal.SIGTSTP):
            guards.callback(signal.signal, sig, signal.signal(sig, signal.SIG_IGN))
        try:
            unit("stop")
            with as_author(account):
                entry, attrs, original = read_config(directory)
                candidate = updated_config(original, verifier)
                replace_config(directory, entry, attrs, candidate)
            unit("start")
            healthy(check_homepage)
        except Exception:
            restored = True
            if candidate is not None:
                try:
                    unit("stop")
                    with as_author(account):
                        current, current_attrs, data = read_config(directory)
                        if data == candidate:
                            replace_config(directory, current, attrs, original)
                        elif data != original or current_attrs != attrs:
                            raise ResetError("Concurrent settings change.")
                except Exception:
                    restored = False
            try:
                unit("start")
                healthy(check_homepage)
            except Exception:
                restored = False
            if not restored:
                raise ResetError("Recovery needs root attention. Check the configuration and service health.") from None
            raise ResetError("The reset failed. The previous configuration and service are active.") from None


def after_pairing():
    if not local_console():
        return 1
    try:
        if not re.fullmatch(r"https://[a-zA-Z0-9.-]+", ORIGIN):
            raise ResetError("Configure the public HTTPS origin in the installed phone-studio-access.py first.")
        account = pwd.getpwnam("asmblog")
        with site_directory(account) as directory:
            with as_author(account):
                url = owner_url(read_config(directory)[2])
            print("Studio sign-in URL:", url, flush=True)
            print("To set a new blog author password, type RESET. To keep your current password, press Enter.")
            if input("> ") != "RESET":
                print("Kept the current Studio password.")
                return 0
            verifier = prompt_hash()
            if verifier is None:
                print("Kept the current Studio password.")
                return 0
            reset_password(directory, account, verifier)
            print("Studio password changed. Update any saved Studio password on Windows.")
            return 0
    except ResetError as error:
        print(str(error))
    except (OSError, EOFError, KeyError, UnicodeError, subprocess.SubprocessError, getpass.GetPassWarning,
            KeyboardInterrupt):
        print("Studio password setup did not finish. Phone pairing is active.")
    return 1
