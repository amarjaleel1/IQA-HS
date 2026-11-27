"""Load and validate JSON configuration files."""
import json


class ConfigError(ValueError):
    pass


def load_config(path: str, required: tuple[str, ...] = ("name", "version")) -> dict:
    """Read a JSON document and check that the required keys exist."""
    with open(path, encoding="utf-8") as handle:
        try:
            data = json.load(handle)
        except json.JSONDecodeError as error:
            raise ConfigError(f"invalid JSON in {path}: {error}") from error
    missing = [key for key in required if key not in data]
    if missing:
        raise ConfigError(f"missing keys: {', '.join(missing)}")
    return data
