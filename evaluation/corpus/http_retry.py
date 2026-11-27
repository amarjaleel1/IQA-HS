"""Retry flaky HTTP calls with exponential backoff and jitter."""
import random
import time
import urllib.request


def fetch_with_retry(url: str, attempts: int = 5, base_delay: float = 0.5) -> bytes:
    """GET a URL, retrying on network errors; the wait doubles after every failure."""
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(url, timeout=10) as response:
                return response.read()
        except OSError:
            if attempt == attempts - 1:
                raise
            delay = base_delay * (2 ** attempt) + random.uniform(0, base_delay)
            time.sleep(delay)
    raise RuntimeError("unreachable")
