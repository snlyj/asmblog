#!/usr/bin/env python3
"""Refresh the blog's local hosting/VPN address ranges without querying visitor IPs."""

import argparse
import contextlib
import ipaddress
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener


DEFAULT_OUTPUT = Path("/var/lib/asmblog-trafficgate/networks.txt")
X4B_REF = "https://api.github.com/repos/X4BNet/lists_vpn/git/ref/heads/main"
X4B_RAW = "https://raw.githubusercontent.com/X4BNet/lists_vpn"
AWS = "https://ip-ranges.amazonaws.com/ip-ranges.json"
GOOGLE = "https://www.gstatic.com/ipranges/cloud.json"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def download(url, limit):
    request = Request(url, headers={"User-Agent": "AsmBlog-IP-feed/1"})
    with build_opener(NoRedirect()).open(request, timeout=20) as response:
        content = response.read(limit + 1)
    if not content or len(content) > limit:
        raise ValueError(f"empty or oversized response from {url}")
    return content


def checked_networks(values, version, minimum, maximum, source):
    result = set()
    count = 0
    for value in values:
        count += 1
        if count > maximum:
            raise ValueError(f"too many IPv{version} records from {source}")
        if not isinstance(value, str) or "/" not in value:
            raise ValueError(f"missing CIDR in {source}")
        net = ipaddress.ip_network(value)
        if (net.version != version or not net.is_global or net.is_multicast
                or net.prefixlen < {4: 8, 6: 16}[version]):
            raise ValueError(f"unexpected IPv{version} range in {source}: {value}")
        result.add(net)
    if len(result) < minimum:
        raise ValueError(f"insufficient IPv{version} ranges from {source}: {len(result)}")
    return result


def build_snapshot():
    reference = json.loads(download(X4B_REF, 16384))["object"]
    revision = reference["sha"]
    if reference["type"] != "commit" or not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise ValueError("invalid X4BNet source revision")

    cloud = json.loads(download(GOOGLE, 2_000_000))["prefixes"]
    aws = json.loads(download(AWS, 8_000_000))
    if not isinstance(cloud, list) or not all(isinstance(p, dict) and
            (("ipv4Prefix" in p) != ("ipv6Prefix" in p)) for p in cloud):
        raise ValueError("unexpected Google Cloud prefix schema")

    lines = [
        "# Hosting and VPN ranges. Generated from public network data.",
        f"# X4BNet/lists_vpn {revision} (MIT), ASN data by IPLocate.io (CC BY-SA 4.0).",
        "# Includes AWS and Google Cloud public ranges. See sources.md for attribution.",
    ]
    reports = []
    for version, x4b_min, aws_key, aws_field, google_field, google_min in (
        (4, 20000, "prefixes", "ip_prefix", "ipv4Prefix", 200),
        (6, 3000, "ipv6_prefixes", "ipv6_prefix", "ipv6Prefix", 20),
    ):
        url = f"{X4B_RAW}/{revision}/output/datacenter/ipv{version}.txt"
        entries = download(url, 4_000_000).decode("ascii").splitlines()
        nets = checked_networks(entries, version, x4b_min, 150000, "X4BNet")
        x4b_count = len(nets)
        aws_nets = checked_networks(
            (p[aws_field] for p in aws[aws_key] if p["service"] == "AMAZON"),
            version, 500, 50000, "AWS")
        google_nets = checked_networks(
            (p[google_field] for p in cloud if google_field in p),
            version, google_min, 25000, "Google Cloud")
        nets.update(aws_nets, google_nets)
        merged = list(ipaddress.collapse_addresses(nets))
        # Never activate an unexpectedly sweeping feed, even with valid individual CIDRs.
        if sum(n.num_addresses for n in merged) > {4: 2**30, 6: 2**113}[version]:
            raise ValueError(f"implausibly large total IPv{version} coverage")
        lines.extend(map(str, merged))
        reports.append(f"IPv{version}: {len(merged)} merged "
                       f"(X4BNet {x4b_count}, AWS {len(aws_nets)}, Google {len(google_nets)})")
    return "\n".join(lines) + "\n", "; ".join(reports)


@contextlib.contextmanager
def update_lock(output):
    # The deployment provisions this parent directory for the updater alone.
    with output.with_name(output.name + ".lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def refresh(output):
    output.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    with update_lock(output):
        snapshot, report = build_snapshot()
        fd, pending = tempfile.mkstemp(prefix=".networks-", dir=output.parent)
        try:
            with os.fdopen(fd, "w", encoding="ascii", newline="\n") as f:
                f.write(snapshot)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(pending, 0o644)
            os.replace(pending, output)
            if os.name == "posix":
                dfd = os.open(output.parent, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(dfd)
                finally:
                    os.close(dfd)
        finally:
            Path(pending).unlink(missing_ok=True)
        print(f"Updated {output}. {report}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    try:
        refresh(args.output)
    except (OSError, ValueError, KeyError, TypeError, URLError) as error:
        sys.exit(f"Network feed update failed: {error}")
