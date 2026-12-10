"""Check the public site's DNS records without contacting an address from DNS."""
from concurrent.futures import ThreadPoolExecutor
import http.client
import ipaddress
import json
import os
from pathlib import Path
import socket
import ssl
import tempfile
import time


# Set these pins in the installed operator-owned copy before enabling the timer.
SITE = ""  # e.g. blog.example.org
EXPECTED = {1: set(), 28: set(), 5: set(), 64: set(), 65: set()}  # e.g. 1: {"192.0.2.10"}
RESOLVERS = (
    ("cloudflare-dns.com", "1.1.1.1", "/dns-query"),
    ("dns.google", "8.8.8.8", "/resolve"),
)
STATUS = Path("/var/lib/asmblog-domain-watch/status.json")
MAX_RESPONSE = 32768
CHANGED = "public DNS records differ from the site's expected destination"
UNVERIFIED = "at least one public resolver check was unavailable or incomplete"


def matches_records(reply, qtype):
    """Return False for observed drift. Raise ValueError for an inconclusive reply."""
    if not isinstance(reply, dict) or reply.get("TC") is not False or reply.get("CD") is not False:
        raise ValueError("incomplete DNS response")
    questions = reply.get("Question")
    if not isinstance(questions, list) or len(questions) != 1 or not isinstance(questions[0], dict):
        raise ValueError("unexpected question")
    question = questions[0]
    if (str(question.get("name")).lower().removesuffix(".") != SITE
            or type(question.get("type")) is not int or question["type"] != qtype):
        raise ValueError("unexpected question")
    code = reply.get("Status")
    if type(code) is not int or code not in (0, 3):
        raise ValueError("resolver error")
    answers = reply.get("Answer", [])
    if not isinstance(answers, list):
        raise ValueError("invalid answer section")
    values = set()
    for record in answers:
        if (not isinstance(record, dict) or not isinstance(record.get("name"), str)
                or type(record.get("type")) is not int or not isinstance(record.get("data"), str)
                or not record["data"]):
            raise ValueError("invalid answer record")
        if record["name"].lower().removesuffix(".") != SITE:
            continue
        if record["type"] == 5:
            return False
        if record["type"] == qtype:
            if qtype in (1, 28):
                address = ipaddress.ip_address(record["data"])
                if address.version != (4 if qtype == 1 else 6):
                    raise ValueError("unexpected address family")
            values.add(record["data"])
    if code == 3 and values:
        raise ValueError("unexpected positive records in negative answer")
    if not values:
        # Both resolvers supply the zone SOA on authoritative negative answers.
        # An empty/missing Answer alone is insufficient evidence of record removal.
        authority = reply.get("Authority")
        if not isinstance(authority, list) or not any(
            isinstance(rr, dict) and rr.get("type") == 6 and isinstance(rr.get("name"), str)
            and isinstance(rr.get("data"), str) and len(rr["data"].split()) >= 7
            and (SITE == rr["name"].lower().removesuffix(".")
                 or SITE.endswith("." + rr["name"].lower().removesuffix(".")) or rr["name"] == ".")
            for rr in authority
        ):
            raise ValueError("unconfirmed negative answer")
    return code == 0 and values == EXPECTED[qtype]


def query(resolver, qtype, context):
    hostname, address, path = resolver
    path += f"?name={SITE}&type={qtype}&cd=0"
    if hostname == "dns.google":
        path += "&edns_client_subnet=0.0.0.0/0"
    # No redirects, proxies or system DNS lookup. TLS still checks the provider hostname.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as raw:
        raw.settimeout(4)
        raw.connect((address, 443))
        with context.wrap_socket(raw, server_hostname=hostname) as tls:
            connection = http.client.HTTPConnection(hostname, 443, timeout=4)
            connection.sock = tls
            try:
                connection.request("GET", path, headers={"Host": hostname, "Accept": "application/dns-json"})
                with connection.getresponse() as response:
                    if response.status != 200 or response.headers.get_content_type() not in (
                        "application/dns-json", "application/json", "application/x-javascript",
                    ):
                        raise ValueError("unexpected HTTPS response")
                    body = response.read(MAX_RESPONSE + 1)
                    if len(body) > MAX_RESPONSE or response.length:
                        raise ValueError("invalid HTTPS body length")
                    return json.loads(body)
            finally:
                connection.close()


def inspect(resolver, context, fetch):
    issues = {}
    for qtype in EXPECTED:
        try:
            if not matches_records(fetch(resolver, qtype, context), qtype):
                issues["domain_dns"] = CHANGED
        except (OSError, http.client.HTTPException, ValueError, RecursionError):
            issues["domain_dns_probe"] = UNVERIFIED
    return issues


def check(fetch=query):
    context = ssl.create_default_context()
    issues = {}
    with ThreadPoolExecutor(max_workers=len(RESOLVERS)) as pool:
        pending = [pool.submit(inspect, resolver, context, fetch) for resolver in RESOLVERS]
        for future in pending:
            issues.update(future.result())
    return {"checked_at": int(time.time()), "issues": issues}


def publish(path, status):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as stream:
        tmp = Path(stream.name)
        try:
            json.dump(status, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
            os.chmod(tmp, 0o644)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    if not SITE or not EXPECTED[1]:
        raise SystemExit("Set the public hostname and expected A records before enabling the domain watch.")
    publish(STATUS, check())
