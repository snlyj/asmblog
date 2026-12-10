"""Trusted-browser enrollment and attempt budgets, using only RFC test credentials."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops/trafficgate"))
from studio_mfa import GUESS_WINDOW, MAX_GUESSES, PHONE_MAX_AGE, STEP, StudioMFA


TEST_KEY = b"12345678901234567890"


class StudioPhoneTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = root / "mfa.sqlite3"
        self.clock = Mock(return_value=3000)
        self.mfa = StudioMFA(TEST_KEY, self.path, self.clock)

    def code(self):
        return self.mfa._code(self.clock.return_value // STEP)

    def advance(self, seconds=STEP):
        self.clock.return_value += seconds

    def register(self):
        status, retry, token = self.mfa.register_phone(self.code())
        self.assertEqual((status, retry), (204, 0))
        self.assertRegex(token, r"\A[0-9a-f]{64}\Z")
        return token

    def wrong_code(self):
        step = self.clock.return_value // STEP
        valid = {self.mfa._code(n) for n in (step - 1, step, step + 1)}
        return next(x for x in ("000000", "000001", "000002", "000003") if x not in valid)

    def test_preserves_existing_public_lockout_and_consumed_step(self):
        path = self.path.with_name("old.sqlite3")
        path.touch(mode=0o600)
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("""CREATE TABLE budget (id INTEGER PRIMARY KEY CHECK (id=1),
                          last_step INTEGER NOT NULL, started INTEGER NOT NULL, failures INTEGER NOT NULL)""")
            db.execute("INSERT INTO budget VALUES (1,100,2990,5)")
        upgraded = StudioMFA(TEST_KEY, path, self.clock)
        self.assertEqual(upgraded.verify(self.code()), (429, GUESS_WINDOW - 10))
        self.assertEqual(upgraded.register_phone(self.code()), (401, 0, None))
        self.advance()
        status, _, token = upgraded.register_phone(self.code())
        self.assertEqual(status, 204)
        self.assertTrue(StudioMFA(TEST_KEY, path, self.clock).phone_status(token))
        self.assertEqual(upgraded.verify(self.code()), (429, GUESS_WINDOW - 10 - STEP))

    def test_each_action_requires_a_fresh_code(self):
        self.assertEqual(self.mfa.verify(self.code()), (204, 0))
        self.assertEqual(self.mfa.register_phone(self.code()), (401, 0, None))
        self.advance()
        token = self.register()
        self.assertEqual(self.mfa.verify(self.code()), (401, 0))
        self.assertEqual(self.mfa.verify(self.code(), token), (401, 0))
        self.advance()
        self.assertEqual(self.mfa.verify(self.code(), token), (204, 0))
        self.assertEqual(self.mfa.verify(self.code()), (401, 0))
        self.assertEqual(self.mfa.register_phone(self.code()), (401, 0, None))

    def test_malformed_codes_never_consume_guess_budgets(self):
        token = self.register()
        self.advance()
        for bad in (None, "", "12345", "1234567", " 000000", "000000\n", "０１２３４５", 123456):
            with self.subTest(bad=bad):
                self.assertEqual(self.mfa.verify(bad), (401, 0))
                self.assertEqual(self.mfa.verify(bad, token), (401, 0))
                self.assertEqual(self.mfa.register_phone(bad), (401, 0, None))
        self.assertEqual(self.mfa.verify(self.code()), (204, 0))
        self.advance()
        self.assertEqual(self.mfa.verify(self.code(), token), (204, 0))
        self.advance()
        self.register()

    def test_unknown_claims_share_public_pool_and_phone_login_does_not_reset_it(self):
        token = self.register()
        self.advance()
        claims = [None, token[:60], "F" * 64, "a" * 64, "b" * 64]
        for claim in claims:
            self.assertFalse(self.mfa.phone_status(claim))
            self.assertFalse(self.mfa.forget_phone(claim))
            self.assertEqual(self.mfa.verify(self.wrong_code(), claim), (401, 0))
        self.assertEqual(self.mfa.verify(self.code(), "c" * 64), (429, GUESS_WINDOW))
        self.assertEqual(self.mfa.verify(self.code(), token), (204, 0))
        self.advance()
        self.assertEqual(self.mfa.verify(self.code()), (429, GUESS_WINDOW - STEP))
        self.advance(GUESS_WINDOW - STEP)
        self.assertEqual(self.mfa.verify(self.code()), (204, 0))

    def test_phone_attempts_survive_public_success_replacement_and_revocation(self):
        original = self.register()
        self.advance()
        for _ in range(MAX_GUESSES):
            self.assertEqual(self.mfa.verify(self.wrong_code(), original), (401, 0))
        self.assertEqual(self.mfa.verify(self.code(), original), (429, GUESS_WINDOW))
        self.assertEqual(self.mfa.verify(self.code()), (204, 0))
        self.advance()
        replacement = self.register()
        self.assertNotEqual(replacement, original)
        self.assertFalse(self.mfa.phone_status(original))
        self.assertFalse(self.mfa.forget_phone(original))
        self.assertEqual(self.mfa.verify(self.code(), replacement), (429, GUESS_WINDOW - STEP))
        self.assertTrue(self.mfa.forget_phone(replacement))
        self.assertFalse(self.mfa.phone_status(replacement))
        self.assertFalse(self.mfa.forget_phone(replacement))
        self.advance()
        third = self.register()
        self.assertEqual(self.mfa.verify(self.code(), third), (429, GUESS_WINDOW - 2 * STEP))
        self.advance()
        self.assertEqual(self.mfa.verify(self.code(), replacement), (204, 0))

    def test_enrollment_lockout_survives_login_in_both_pools(self):
        token = self.register()
        for _ in range(MAX_GUESSES):
            self.assertEqual(self.mfa.register_phone(self.wrong_code()), (401, 0, None))
        self.advance()
        self.assertEqual(self.mfa.verify(self.code()), (204, 0))
        self.advance()
        self.assertEqual(self.mfa.verify(self.code(), token), (204, 0))
        reopened = StudioMFA(TEST_KEY, self.path, self.clock)
        self.assertEqual(reopened.register_phone(self.code()), (429, GUESS_WINDOW - 2 * STEP, None))
        self.assertTrue(reopened.phone_status(token))
        self.advance(GUESS_WINDOW - 2 * STEP)
        self.register()

    def test_expiry_is_absolute_and_seed_rotation_invalidates_the_cookie(self):
        token = self.register()
        data = self.path.read_bytes()
        self.assertNotIn(token.encode(), data)
        self.assertNotIn(bytes.fromhex(token), data)
        changed = StudioMFA(b"replacement test key", self.path, self.clock)
        self.assertFalse(changed.phone_status(token))
        self.assertFalse(changed.forget_phone(token))
        self.advance(PHONE_MAX_AGE - 1)
        self.assertTrue(self.mfa.phone_status(token))
        self.assertEqual(self.mfa.verify(self.code(), token), (204, 0))
        self.advance(1)
        self.assertFalse(self.mfa.phone_status(token))
        for _ in range(MAX_GUESSES):
            self.assertEqual(self.mfa.verify(self.wrong_code()), (401, 0))
        self.assertEqual(self.mfa.verify(self.code(), token), (429, GUESS_WINDOW))

    def test_failed_enrollment_storage_rolls_back_code_and_preserves_registration(self):
        previous = self.register()
        self.advance()
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("""CREATE TRIGGER fail_storage BEFORE INSERT ON trusted_phone
                          BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END""")
        with self.assertRaises(sqlite3.Error):
            self.mfa.register_phone(self.code())
        self.assertTrue(self.mfa.phone_status(previous))
        self.assertEqual(self.mfa.verify(self.code(), previous), (204, 0))

    def test_concurrent_login_and_enrollment_share_one_replay_counter(self):
        previous = self.register()
        self.advance()
        code = self.code()
        ready = threading.Barrier(3)

        def attempt(action):
            ready.wait(timeout=5)
            return action()

        actions = [lambda: self.mfa.verify(code), lambda: self.mfa.verify(code, previous),
                   lambda: self.mfa.register_phone(code)]
        with ThreadPoolExecutor(3) as pool:
            public, phone, enrollment = pool.map(attempt, actions)
        self.assertCountEqual([public[0], phone[0], enrollment[0]], [204, 401, 401])
        self.assertEqual(self.mfa.phone_status(previous), enrollment[0] != 204)
        self.assertEqual(self.mfa.phone_status(enrollment[2]), enrollment[0] == 204)

    def test_concurrent_guesses_are_counted_once_in_their_own_pool(self):
        token = self.register()
        wrong = self.wrong_code()
        actions = [lambda: self.mfa.verify(wrong), lambda: self.mfa.verify(wrong, token),
                   lambda: self.mfa.register_phone(wrong)]
        with ThreadPoolExecutor(4) as pool:
            pending = [[] for _ in actions]
            for _ in range(MAX_GUESSES + 2):
                for group, action in zip(pending, actions):
                    group.append(pool.submit(action))
            for group in pending:
                self.assertCountEqual([f.result()[0] for f in group], [401] * MAX_GUESSES + [429, 429])

    def test_concurrent_forget_with_old_token_cannot_remove_new_registration(self):
        old = self.register()
        self.advance()
        ready = threading.Barrier(2)

        def forget():
            ready.wait(timeout=5)
            return self.mfa.forget_phone(old)

        with ThreadPoolExecutor(1) as pool:
            old_forget = pool.submit(forget)
            ready.wait(timeout=5)
            new = self.register()
            old_forget.result()
        self.assertTrue(self.mfa.phone_status(new))
        self.assertFalse(self.mfa.phone_status(old))


if __name__ == "__main__":
    unittest.main()
