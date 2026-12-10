"""Read complete Caddy JSON entries across its retained lumberjack rotations."""
from contextlib import contextmanager
import gzip
import hashlib
import json
import os
import stat


MAX_TICK = 8 * 1024 * 1024
MAX_LINE = 128 * 1024
# Production rolls logs at 5 MiB. This bounds decompression when locating a cursor.
MAX_CURSOR = 8 * 1024 * 1024
MAX_ROLLS = 16
EVENTS = ("studio_login", "backup_download", "studio_write")


def snapshot(active):
    anchor = active.stat()
    entries = {}
    for path in active.parent.glob(active.stem + "-*"):
        plain = path.with_suffix("") if path.suffix == ".gz" else path
        if plain.suffix != active.suffix:
            continue
        # During compression the complete, original file takes precedence.
        if plain.name not in entries or path == plain:
            entries[plain.name] = path
    if len(entries) > MAX_ROLLS:
        raise ValueError("rotation count exceeds configured scan limit")
    paths = [entries[k] for k in sorted(entries)] + [active]
    files = [(p, p.lstat()) for p in paths]
    if not os.path.samestat(anchor, files[-1][1]):
        raise OSError("rotation in progress")
    return files


@contextmanager
def open_log(item):
    path, expected = item
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as raw:
        actual = os.fstat(raw.fileno())
        if not stat.S_ISREG(actual.st_mode) or not os.path.samestat(expected, actual):
            raise OSError("log changed during enumeration")
        if path.suffix == ".gz":
            if actual.st_size > MAX_CURSOR:
                raise ValueError("compressed rotation exceeds configured scan limit")
            with gzip.GzipFile(fileobj=raw) as log:
                yield log
        else:
            yield raw


def digest(data):
    return hashlib.sha256(data).hexdigest()


def locate(files, cursor):
    if not cursor:
        return 0
    offset = cursor["offset"]
    if type(offset) is not int or not 0 <= offset <= MAX_CURSOR:
        raise ValueError("invalid audit offset")
    candidates = []
    for index, item in enumerate(files):
        path, entry = item
        if not offset:
            if (entry.st_dev, entry.st_ino) == (cursor["dev"], cursor["ino"]):
                return index
            continue
        with open_log(item) as log:
            width = min(128, offset)
            if digest(log.read(width)) != cursor["prefix"]:
                continue
            log.seek(offset - width)
            if digest(log.read(width)) == cursor["tail"]:
                if (entry.st_dev, entry.st_ino) == (cursor["dev"], cursor["ino"]):
                    return index
                candidates.append(index)
    return candidates[0] if len(candidates) == 1 else None


def bookmark(log, entry, offset, skip):
    size = min(128, offset)
    log.seek(0)
    prefix = digest(log.read(size))
    log.seek(offset - size)
    return {"offset": offset, "prefix": prefix, "tail": digest(log.read(size)),
            "dev": entry.st_dev, "ino": entry.st_ino, "skip": skip}


def observe(raw, now, events, buckets, login_rejections):
    row = json.loads(raw)
    stamp, status = int(row["ts"]), int(row["status"])
    req = row["request"]
    method, path = req["method"], req["uri"].partition("?")[0].rstrip("/")
    if stamp > now or (not path and status == 503):
        return
    if 200 <= status < 300:
        if (method, path) == ("POST", "/api/studio/login"):
            key = "studio_login"
        elif (method, path) == ("GET", "/api/studio/backup"):
            key = "backup_download"
        elif method in {"POST", "PUT", "PATCH", "DELETE"} and path.startswith("/api/studio/") and path != "/api/studio/logout":
            key = "studio_write"
        else:
            key = None
        if key:
            events[key] = max(events.get(key, 0), stamp)
    if stamp >= now - 300:
        bucket = buckets.setdefault(stamp, [0, 0, 0])
        bucket[0] += 1
        bucket[1] += int(status in (403, 429))
        bucket[2] += int(500 <= status < 600)
        if (method, path) == ("POST", "/api/studio/login") and status in (401, 403, 429):
            login_rejections[stamp] = login_rejections.get(stamp, 0) + 1


def scan(active, old, now):
    files = snapshot(active)
    cursor = old.get("position")
    events = {k: old.get("events", {}).get(k, 0) for k in EVENTS}
    buckets = {int(k): v for k, v in old.get("buckets", {}).items() if now - 300 <= int(k) <= now}
    login_rejections = {int(k): v for k, v in old.get("login_rejections", {}).items()
                        if now - 300 <= int(k) <= now}
    gap = old.get("last_gap", 0)
    idx = locate(files, cursor)
    if idx is None:
        # The original inode and its compressed successor are both unavailable.
        idx, cursor, gap = 0, None, now
        buckets.clear()
        login_rejections.clear()
    budget = MAX_TICK
    backlog = False
    for i in range(idx, len(files)):
        path, entry = files[i]
        with open_log(files[i]) as log:
            start = cursor["offset"] if i == idx and cursor else 0
            skip = bool(cursor["skip"]) if start else False
            log.seek(start)
            offset = start
            while budget:
                limit = min(MAX_LINE, budget)
                raw = log.readline(limit)
                if not raw:
                    break
                budget -= len(raw)
                if not raw.endswith(b"\n"):
                    if len(raw) == MAX_LINE:
                        skip, gap = True, now
                    elif len(raw) == limit and not budget:
                        # Retry this short partial chunk on the next pass.
                        break
                    elif i == len(files) - 1:
                        break  # The writer will finish the current record.
                    else:
                        skip, gap = True, now
                elif not skip:
                    try:
                        observe(raw, now, events, buckets, login_rejections)
                    except (ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError):
                        gap = now
                offset += len(raw)
                if raw.endswith(b"\n"):
                    skip = False
                if offset >= MAX_CURSOR:
                    # A file outside the known rotation size may exceed the gzip seek budget.
                    # Report the missing suffix; advance to newer retained data when rolled.
                    gap = now
                    if i == len(files) - 1:
                        offset = min(offset, MAX_CURSOR)
                        backlog = True
                    break
            cursor = bookmark(log, entry, offset, skip)
            if not budget:
                backlog = i + 1 < len(files) or bool(log.read(1))
                break
    issues = {}
    if gap and now - gap <= 86400:
        issues["web_audit_gap"] = "web access audit has a gap in the last 24 hours"
    if backlog:
        issues["web_audit_backlog"] = "web access audit is catching up"
    total = sum(v[0] for v in buckets.values())
    if sum(v[1] for v in buckets.values()) >= 100:
        issues["web_denials"] = "many refused web requests in the last five minutes"
    if sum(login_rejections.values()) >= 12:
        issues["studio_login_rejections"] = "repeated Studio login rejections in the last five minutes"
    errors = sum(v[2] for v in buckets.values())
    if errors >= 10 and 10 * errors >= total:
        issues["web_errors"] = "elevated server errors in the last five minutes"
    return {"position": cursor, "events": events, "buckets": buckets,
            "login_rejections": login_rejections, "last_gap": gap}, issues
