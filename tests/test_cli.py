"""CLI regression tests that need only the standard library (see AUDIT_REMEDIATION.md)."""

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest import mock

from semantic_search import cli

ROOT = Path(__file__).resolve().parents[1]

# Simulates an environment without the optional native packages.
_BLOCK_NATIVE = textwrap.dedent(
    """
    import sys
    from importlib.abc import MetaPathFinder

    BLOCKED = ("pymupdf", "fitz", "tree_sitter", "faiss", "numpy", "sentence_transformers", "torch")

    class Blocker(MetaPathFinder):
        def find_spec(self, name, path=None, target=None):
            if name.split(".")[0].startswith(BLOCKED):
                raise ModuleNotFoundError(f"No module named {name!r} (blocked for test)")
            return None

    sys.meta_path.insert(0, Blocker())
    from semantic_search.cli import main
    sys.exit(main(sys.argv[1:]))
    """
)


def _run_without_native(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-c", _BLOCK_NATIVE, *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=60,
    )


class CliWithoutNativeDependenciesTests(unittest.TestCase):
    """PY-01: --help and explain used to crash with ModuleNotFoundError: tree_sitter_java."""

    def test_help_works(self) -> None:
        result = _run_without_native("--help")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("explain", result.stdout)

    def test_explain_works(self) -> None:
        result = _run_without_native("explain", "Find Python functions that get user profiles")
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["plan"]["semantic_query"], "get user profiles")
        self.assertEqual(payload["websearch_query"], "get user profiles")

    def test_search_on_missing_index_works(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            result = _run_without_native(
                "search", "find notes about x", "--db", str(Path(temp_dir) / "none.sqlite3")
            )
        self.assertEqual(result.returncode, 0, result.stderr)


class SearchCommandTests(unittest.TestCase):
    def test_missing_database_is_not_created(self) -> None:
        """PY-06: a read-only search used to create an empty SQLite file (and its folder)."""
        with tempfile.TemporaryDirectory() as temp_dir:
            database = Path(temp_dir) / "sub" / "missing.sqlite3"
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                status = cli.main(["search", "find notes about indexing", "--db", str(database)])
            self.assertEqual(status, 0)
            self.assertFalse(database.exists())
            self.assertFalse(database.parent.exists())
            payload = json.loads(output.getvalue())
            self.assertEqual(payload["results"], [])
            self.assertIn("No index found", payload["warning"])

    def test_query_is_compiled_once(self) -> None:
        """PY-07: _search() compiled the query twice."""
        with tempfile.TemporaryDirectory() as temp_dir:
            database = Path(temp_dir) / "missing.sqlite3"
            with mock.patch.object(cli, "compile_query", wraps=cli.compile_query) as spy:
                with contextlib.redirect_stdout(io.StringIO()):
                    cli.main(["search", "find notes about indexing", "--db", str(database)])
            self.assertEqual(spy.call_count, 1)

    def test_compiler_errors_exit_with_status_2(self) -> None:
        with contextlib.redirect_stderr(io.StringIO()) as err:
            status = cli.main(["explain", "find code about csv limit 5 limit 7"])
        self.assertEqual(status, 2)
        self.assertIn("limit", err.getvalue())


class PackagingTests(unittest.TestCase):
    """PY-07: pyproject lacked [build-system] and a console-script entry point."""

    @unittest.skipIf(sys.version_info < (3, 11), "tomllib requires Python 3.11+")
    def test_pyproject_declares_build_system_and_script(self) -> None:
        import tomllib

        data = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
        self.assertIn("build-backend", data["build-system"])
        self.assertEqual(
            data["project"]["scripts"]["semantic-search"], "semantic_search.cli:main"
        )


if __name__ == "__main__":
    unittest.main()
