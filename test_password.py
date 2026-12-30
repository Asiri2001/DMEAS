import unittest

from accounts import validate_password


class PasswordTests(unittest.TestCase):
    def test_password_limits(self):
        for password in ('abc123', 'a' * 128):
            validate_password(password)
        for password in ('abc12', '      ', 'a' * 129):
            with self.subTest(length=len(password)), self.assertRaises(ValueError):
                validate_password(password)
