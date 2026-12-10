import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


MODULE = Path(__file__).resolve().parents[1] / "ops" / "health" / "domain.py"
spec = importlib.util.spec_from_file_location("domain", MODULE)
domain = importlib.util.module_from_spec(spec)
spec.loader.exec_module(domain)


def reply(qtype, data=()):
    result = {
        "Status": 0, "TC": False, "CD": False,
        "Question": [{"name": domain.SITE + ".", "type": qtype}],
    }
    if data:
        result["Answer"] = [{"name": domain.SITE, "type": qtype, "data": value} for value in data]
    else:
        result["Authority"] = [{"name": "example.org.", "type": 6, "data": "ns. admin. 7 6 5 4 3"}]
    return result


def baseline(resolver, qtype, context):
    return reply(qtype, domain.EXPECTED[qtype])


class DomainWatchTests(unittest.TestCase):
    def setUp(self):
        # A local installation may have different pins. Tests always use synthetic DNS.
        site = patch.object(domain, "SITE", "blog.example.org")
        expected = patch.object(domain, "EXPECTED", {1: {"192.0.2.10"}, 28: set(), 5: set(), 64: set(), 65: set()})
        site.start()
        expected.start()
        self.addCleanup(site.stop)
        self.addCleanup(expected.stop)

    def test_two_complete_resolvers(self):
        calls = []

        def fetch(resolver, qtype, context):
            calls.append((resolver[0], qtype))
            return baseline(resolver, qtype, context)

        result = domain.check(fetch)
        self.assertEqual(result["issues"], {})
        self.assertIsInstance(result["checked_at"], int)
        self.assertCountEqual(calls, [(r[0], q) for r in domain.RESOLVERS for q in domain.EXPECTED])

    def test_ipv4_set_and_empty_records(self):
        for values in ([], ["192.0.2.4"], ["192.0.2.4", "192.0.2.10"]):
            self.assertFalse(domain.matches_records(reply(1, values), 1))
        for qtype, value in [(28, "2001:db8::1"), (5, "alias.example."), (64, "0 alias.example."), (65, "1 .")]:
            self.assertFalse(domain.matches_records(reply(qtype, [value]), qtype))
        aliased = reply(1, ["192.0.2.10"])
        aliased["Answer"].append({"name": domain.SITE, "type": 5, "data": "other.example."})
        self.assertFalse(domain.matches_records(aliased, 1))
        absent = reply(28)
        absent["Status"] = 3
        self.assertFalse(domain.matches_records(absent, 28))

    def test_incomplete_results_are_probe_failures(self):
        for update in [
            {"TC": True}, {"CD": True}, {"Question": []}, {"Status": 2}, {"Status": True},
            {"Question": [{"name": "other.example.", "type": 28}]}, {"Answer": {}},
            {"Authority": []}, {"Answer": [{"name": domain.SITE, "type": 28}]},
            {"Answer": [{"name": domain.SITE, "type": 28, "data": "not an address"}]},
            {"Answer": [{"name": domain.SITE, "type": 28, "data": "192.0.2.4"}]},
            {"Status": 3, "Answer": [{"name": domain.SITE, "type": 28, "data": "2001:db8::4"}]},
            {"Authority": [{"name": "elsewhere.example.", "type": 6, "data": "ns. a. 1 2 3 4 5"}]},
        ]:
            with self.subTest(update=update), self.assertRaises(ValueError):
                domain.matches_records(dict(reply(28), **update), 28)

    def test_one_resolver_reports_drift_while_other_fails(self):
        def fetch(resolver, qtype, context):
            if resolver == domain.RESOLVERS[0] and qtype == 65:
                return reply(qtype, ["0 another.example."])
            if resolver == domain.RESOLVERS[1] and qtype == 1:
                raise TimeoutError
            return baseline(resolver, qtype, context)

        self.assertEqual(domain.check(fetch)["issues"], {
            "domain_dns": domain.CHANGED, "domain_dns_probe": domain.UNVERIFIED,
        })

    def test_transport_uses_only_provider_ip_and_validated_host(self):
        for resolver in domain.RESOLVERS:
            with patch.object(domain.socket, "socket") as sock, patch.object(domain.http.client, "HTTPConnection") as conn:
                with patch.object(domain.ssl, "create_default_context") as ssl_default:
                    context = ssl_default.return_value
                    raw = sock.return_value.__enter__.return_value
                    response = conn.return_value.getresponse.return_value.__enter__.return_value
                    response.length = 0
                    response.status = 200
                    response.headers.get_content_type.return_value = "application/json"
                    response.read.return_value = json.dumps(reply(28)).encode()
                    self.assertEqual(domain.query(resolver, 28, context), reply(28))
                    raw.connect.assert_called_once_with((resolver[1], 443))
                    context.wrap_socket.assert_called_once_with(raw, server_hostname=resolver[0])
                    _, path = conn.return_value.request.call_args.args
                    self.assertTrue(path.startswith(resolver[2] + "?name=" + domain.SITE + "&type=28"))
                    self.assertEqual(conn.return_value.request.call_args.kwargs["headers"]["Host"], resolver[0])
                    response.status = 302
                    with self.assertRaises(ValueError):
                        domain.query(resolver, 28, context)
                    response.status = 200
                    response.read.return_value = b"x" * (domain.MAX_RESPONSE + 1)
                    with self.assertRaises(ValueError):
                        domain.query(resolver, 28, context)

    def test_atomic_state_is_limited_to_public_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "status.json"
            for status in ({"checked_at": 10, "issues": {}}, {"checked_at": 11, "issues": {"domain_dns": domain.CHANGED}}):
                domain.publish(path, status)
                self.assertEqual(json.loads(path.read_text()), status)
                self.assertEqual(list(path.parent.iterdir()), [path])


if __name__ == "__main__":
    unittest.main()
