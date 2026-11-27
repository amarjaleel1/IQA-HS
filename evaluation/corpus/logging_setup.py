"""Configure application logging with a rotating file handler."""
import logging
from logging.handlers import RotatingFileHandler


def configure_logging(path: str = "app.log", level: int = logging.INFO) -> logging.Logger:
    handler = RotatingFileHandler(path, maxBytes=5_000_000, backupCount=3)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger = logging.getLogger("app")
    logger.setLevel(level)
    logger.addHandler(handler)
    return logger
