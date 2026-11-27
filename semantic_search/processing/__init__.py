from typing import TYPE_CHECKING

__all__ = ["process_file"]

if TYPE_CHECKING:  # pragma: no cover
    from .pipeline import process_file


def __getattr__(name: str):
    # Lazy export: importing a light submodule such as `processing.errors` must not pull
    # in PyMuPDF / tree-sitter (the CLI's `explain` and `--help` need neither).
    if name == "process_file":
        from .pipeline import process_file

        return process_file
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
