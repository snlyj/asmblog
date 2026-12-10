"""Exercise the production backup pipeline against temporary keys and databases."""
from contextlib import closing
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import unittest

OPS = Path(__file__).resolve().parents[1] / "ops"
sys.path.insert(0, str(OPS / "trafficgate"))
from visitors import VisitorRegistry


@unittest.skipUnless(sys.platform.startswith("linux") and shutil.which("openssl") and shutil.which("flock"),
                     "Linux backup job uses openssl, bash and flock")
class BackupJobTests(unittest.TestCase):
    def test_seal_two_recipients_pull_and_refresh(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("state", "runtime", "keys"):
                (root / name).mkdir()
            for name in ("original", "recovery"):
                subprocess.run(["openssl", "req", "-new", "-x509", "-newkey", "rsa:2048", "-nodes",
                                "-days", "1", "-subj", "/CN=test-" + name,
                                "-keyout", root / "keys" / (name + ".key"),
                                "-out", root / "keys" / (name + ".crt")],
                               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            live = root / "web"
            reg = VisitorRegistry(directory=live)
            reg.close()
            ssh = root / "fail2ban.db"
            with closing(sqlite3.connect(ssh)) as db, db:
                db.execute("CREATE TABLE bips(ip TEXT,jail TEXT,bantime INTEGER)")
                db.execute("INSERT INTO bips VALUES('192.0.2.3','sshd',-1)")
            helper = root / "helper.py"
            helper.write_text((OPS / "health/ban_recovery.py").read_text().replace(
                "/var/lib/asmblog-visitors/visitors.sqlite3", str(live / "visitors.sqlite3")).replace(
                "/var/lib/fail2ban/fail2ban.sqlite3", str(ssh)))
            job = root / "backup-bans.sh"
            replacements = {
                "/var/lib/asmblog-ban-backup": "state", "/run/asmblog-ban-backup": "runtime",
                "/etc/asmblog/backup-recipient.pem": "keys/original.crt",
                "/etc/asmblog/backup-recovery-recipient.pem": "keys/recovery.crt",
                "/usr/local/lib/asmblog-health/ban_recovery.py": "helper.py",
            }
            source = (OPS / "health/backup-bans.sh").read_text()
            for original, local in replacements.items():
                source = source.replace(original, str(root / local))
            job.write_text(source)
            def seal():
                subprocess.run(["bash", job], check=True)
                return next((root / "state").glob("*.cms")).read_bytes()
            first = seal()
            self.assertEqual(seal(), first)
            with closing(sqlite3.connect(ssh)) as db, db:
                db.execute("INSERT INTO bips VALUES('192.0.2.4','sshd',-1)")
            actual = seal()
            self.assertNotEqual(actual, first)
            self.assertTrue((root / "state/.last-success").is_file())
            for name in ("original", "recovery"):
                plaintext = subprocess.run(["openssl", "cms", "-decrypt", "-binary", "-inform", "DER",
                                            "-recip", root / "keys" / (name + ".crt"),
                                            "-inkey", root / "keys" / (name + ".key")],
                                           check=True, input=actual, capture_output=True).stdout
                with tarfile.open(fileobj=io.BytesIO(plaintext), mode="r:gz") as tar:
                    self.assertEqual(tar.getnames(), ["permanent-bans.jsonl"])
                    records = [json.loads(row) for row in tar.extractfile("permanent-bans.jsonl")]
                    self.assertEqual(records[-1], ["complete", 0, 2])
            read = root / "reader.sh"
            read.write_text((OPS / "read-backup.sh").read_text().replace("/var/lib/asmblog-ban-backup", str(root / "state")))
            def pull(cmd):
                return subprocess.check_output(["bash", read], env={**os.environ, "SSH_ORIGINAL_COMMAND": cmd})
            manifest = pull("security-list").decode().strip().split()
            self.assertEqual(manifest[1:], [hashlib.sha256(actual).hexdigest(), str(len(actual))])
            self.assertEqual(pull("security-get " + manifest[0]), actual)


if __name__ == "__main__":
    unittest.main()
