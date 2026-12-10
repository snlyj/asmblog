"""Exercise the deployment-integrity check with synthetic files."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("integrity", ROOT / "ops/health/integrity.py")
integrity = importlib.util.module_from_spec(spec)
spec.loader.exec_module(integrity)


class IntegrityTest(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.file = folder / "layout.html"
        self.file.write_bytes(b"reviewed theme")
        self.baseline = folder / "integrity.json"
        self.enterContext(patch.object(integrity, "FILES", (self.file,)))
        self.enterContext(patch.object(integrity, "BASELINE", self.baseline))
        uid = os.getuid() if hasattr(os, "getuid") else None
        if uid not in (0, None):
            self.enterContext(patch.object(integrity, "admin_owned", side_effect=lambda st: st.st_uid == uid))
        self.enterContext(patch.object(os, "geteuid", create=True, return_value=0))

    def test_changes_require_explicit_record_and_failed_record_keeps_baseline(self):
        self.assertFalse(integrity.valid())
        self.assertFalse(self.baseline.exists())
        integrity.record()
        original = self.baseline.read_bytes()
        self.assertTrue(integrity.valid())
        self.file.write_bytes(b"different theme")
        self.assertFalse(integrity.valid())
        self.assertEqual(original, self.baseline.read_bytes())
        self.file.unlink()
        self.assertFalse(integrity.valid())
        with self.assertRaises(OSError):
            integrity.record()
        self.assertEqual(original, self.baseline.read_bytes())

    def test_malformed_oversized_missing_key_and_unreadable_inputs_fail_closed(self):
        integrity.record()
        for data in (b"{}", b"[]", b"{", b"x" * 16385, json.dumps({"extra": "000"}).encode()):
            self.baseline.write_bytes(data)
            self.assertFalse(integrity.valid())
        integrity.record()
        with patch.object(integrity, "open_file", side_effect=PermissionError):
            self.assertFalse(integrity.valid())
        self.file.write_bytes(b"x" * (1024 * 1024 + 1))
        self.assertFalse(integrity.valid())

    @unittest.skipUnless(os.name == "posix", "Unix permission bits")
    def test_baseline_permissions(self):
        integrity.record()
        self.assertEqual(self.baseline.stat().st_mode & 0o777, 0o600)
        self.baseline.chmod(0o644)
        self.assertFalse(integrity.valid())

    def test_symlink_replacement_with_identical_contents(self):
        integrity.record()
        target = self.file.with_name("renamed.html")
        self.file.rename(target)
        try:
            self.file.symlink_to(target)
        except OSError as error:
            if os.name != "nt":
                raise
            self.skipTest(f"symlink creation unavailable ({error.winerror})")
        self.assertFalse(integrity.valid())


if __name__ == "__main__":
    unittest.main()
