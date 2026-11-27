"""In-memory session store with expiry for logged-in users."""
import secrets
import time


class SessionStore:
    def __init__(self, ttl_seconds: int = 3600) -> None:
        self.ttl = ttl_seconds
        self._sessions: dict[str, tuple[str, float]] = {}

    def create(self, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        self._sessions[token] = (user_id, time.time() + self.ttl)
        return token

    def resolve(self, token: str) -> str | None:
        entry = self._sessions.get(token)
        if entry is None or entry[1] < time.time():
            self._sessions.pop(token, None)
            return None
        return entry[0]
