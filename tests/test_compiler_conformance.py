"""The Python compiler must match the shared golden file used by the TypeScript compiler
(frontend/tests/unit/compiler-conformance.test.ts). Standard library only."""

import json
import unittest
from pathlib import Path

from semantic_search.compiler import compile_query
from semantic_search.compiler.errors import CompilerError
from semantic_search.compiler.ir import print_filters, print_predicate

CASES_FILE = Path(__file__).resolve().parents[1] / "conformance" / "compiler-cases.json"
CASES = json.loads(CASES_FILE.read_text(encoding="utf-8"))["cases"]


def observe(case_id: str, query: str) -> dict[str, object]:
    def codes(diagnostics, severity: str) -> list[str]:
        return [f"{d.code}@{d.line}:{d.column}" for d in diagnostics if d.severity == severity]

    try:
        result = compile_query(query)
    except CompilerError as error:
        failed_stage = next(d.stage for d in error.diagnostics if d.severity == "error")
        return {
            "id": case_id,
            "query": query,
            "ok": False,
            "failedStage": failed_stage,
            "errors": codes(error.diagnostics, "error"),
            "warnings": codes(error.diagnostics, "warning"),
        }
    return {
        "id": case_id,
        "query": query,
        "ok": True,
        "warnings": codes(result.diagnostics, "warning"),
        "limit": result.optimized_search_ir.limit,
        "ir": {
            "predicate": print_predicate(result.search_ir.predicate),
            "filters": print_filters(result.search_ir.filters),
        },
        "optimized": {
            "predicate": print_predicate(result.optimized_search_ir.predicate),
            "filters": print_filters(result.optimized_search_ir.filters),
            "semanticText": result.optimized_search_ir.semantic_text,
        },
        "rewrites": [r.rule for r in result.rewrites],
        "websearch": result.websearch_query,
    }


class CompilerConformanceTests(unittest.TestCase):
    def test_has_meaningful_number_of_cases(self) -> None:
        self.assertGreaterEqual(len(CASES), 50)

    def test_every_case_matches_the_typescript_compiler(self) -> None:
        for case in CASES:
            with self.subTest(case=case["id"]):
                self.assertEqual(observe(case["id"], case["query"]), case)


if __name__ == "__main__":
    unittest.main()
