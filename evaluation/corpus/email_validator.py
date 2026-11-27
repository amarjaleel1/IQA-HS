"""Validate e-mail addresses submitted through a sign-up form."""
import re

PATTERN = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")


def is_valid_email(address: str) -> bool:
    """Reject empty strings, missing @, and domains without a dot."""
    return bool(address) and len(address) <= 254 and PATTERN.match(address) is not None


def normalise_email(address: str) -> str:
    local, _, domain = address.strip().partition("@")
    return f"{local}@{domain.lower()}"
