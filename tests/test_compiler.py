import unittest

from semantic_search.compiler import compile_query
from semantic_search.compiler.errors import (
    CompilerError,
    LexicalError,
    ParseError,
    SemanticError,
)
from semantic_search.compiler.ir import print_predicate
from semantic_search.compiler.lexer import Lexer


def filters_of(result) -> dict[str, str]:
    return {f.field: f.value for f in result.optimized_search_ir.filters}


def predicate_of(result) -> str:
    return print_predicate(result.optimized_search_ir.predicate)


class LexerTests(unittest.TestCase):
    def test_classifies_query_tokens_and_preserves_positions(self) -> None:
        tokens = Lexer().tokenize("Find Python functions about CSV")
        self.assertEqual(
            [token.kind.value for token in tokens],
            ["ACTION", "LANGUAGE", "TARGET", "RELATION", "WORD", "EOF"],
        )
        self.assertEqual(tokens[1].position, 5)
        self.assertEqual((tokens[1].line, tokens[1].column), (1, 6))
        self.assertEqual(tokens[2].value, "function")

    def test_preserves_quoted_topic_phrase(self) -> None:
        tokens = Lexer().tokenize('find notes "neural networks"')
        self.assertEqual(tokens[2].value, "neural networks")
        self.assertEqual(tokens[2].kind.value, "PHRASE")

    def test_rejects_unclosed_quotes(self) -> None:
        with self.assertRaises(LexicalError):
            Lexer().tokenize('find notes "neural networks')

    def test_recognises_field_filters_and_operators(self) -> None:
        kinds = [t.kind.value for t in Lexer().tokenize("lang:python csv OR json -excel NOT xml")]
        self.assertEqual(
            kinds,
            ["FIELD", "COLON", "LANGUAGE", "WORD", "OR", "WORD", "MINUS", "WORD", "NOT", "WORD", "EOF"],
        )

    def test_reports_line_and_column(self) -> None:
        with self.assertRaises(LexicalError) as caught:
            Lexer().tokenize('find notes\nabout "x')
        diagnostic = caught.exception.diagnostics[0]
        self.assertEqual((diagnostic.code, diagnostic.line, diagnostic.column), ("L002", 2, 7))


class CompilerPipelineTests(unittest.TestCase):
    def test_generates_and_optimizes_code_search_ir(self) -> None:
        result = compile_query("Find Python functions that process CSV files")
        self.assertEqual(
            {f.field: f.value for f in result.search_ir.filters},
            {"kind": "code", "symbol": "function", "language": "python"},
        )
        # kind=code is implied by symbol/language and removed by the optimiser.
        self.assertEqual(filters_of(result), {"symbol": "function", "language": "python"})
        self.assertEqual(predicate_of(result), "process AND csv AND files")
        self.assertEqual(result.plan.lexical_query, '"process" AND "csv" AND "files"')
        self.assertEqual(result.plan.filters, {"symbol_kind": "function", "language": "python"})
        self.assertEqual(result.plan.fusion, "rrf")

    def test_defaults_action_and_limit_and_keeps_descriptive_terms(self) -> None:
        result = compile_query("notes about neural networks")
        self.assertEqual(result.semantic.action, "find")
        self.assertEqual(result.plan.limit, 10)
        self.assertEqual(predicate_of(result), "neural AND networks")
        self.assertEqual(filters_of(result), {"kind": "document"})

    def test_parses_explicit_limit(self) -> None:
        result = compile_query("find code about parsing limit 25")
        self.assertEqual(result.plan.limit, 25)
        self.assertEqual(predicate_of(result), "parsing")

    def test_rejects_conflicting_targets(self) -> None:
        with self.assertRaises(SemanticError):
            compile_query("find documents and functions about indexing")

    def test_rejects_language_filter_for_document_search(self) -> None:
        with self.assertRaises(SemanticError):
            compile_query("find Python documents about indexing")

    def test_rejects_empty_topic_and_invalid_limit(self) -> None:
        with self.assertRaises(SemanticError):
            compile_query("find Python functions")
        with self.assertRaises(SemanticError):
            compile_query("find notes about indexing limit 101")


class KeywordsInTopicRegressionTests(unittest.TestCase):
    """PY-02: everyday English keywords inside the topic must not abort parsing."""

    def test_action_word_after_relation_is_topic(self) -> None:
        result = compile_query("Find Python functions that get user profiles")
        self.assertEqual(result.semantic.action, "find")
        self.assertEqual(predicate_of(result), "get AND user AND profiles")
        self.assertEqual(filters_of(result)["symbol"], "function")

    def test_list_after_relation_is_topic(self) -> None:
        self.assertEqual(predicate_of(compile_query("find functions that list users")), "list AND users")

    def test_limit_without_number_is_topic(self) -> None:
        result = compile_query("find code about rate limit handling")
        self.assertEqual(predicate_of(result), "rate AND limit AND handling")
        self.assertEqual(result.plan.limit, 10)

    def test_target_word_after_relation_is_topic(self) -> None:
        result = compile_query("find functions that create class instances")
        self.assertEqual(filters_of(result)["symbol"], "function")
        self.assertEqual(predicate_of(result), "create AND class AND instances")

    def test_leading_action_still_structural(self) -> None:
        result = compile_query("show notes about indexing")
        self.assertEqual(result.semantic.action, "show")
        self.assertEqual(predicate_of(result), "indexing")

    def test_duplicate_limit_directive_rejected(self) -> None:
        """PY-07: a second numeric limit used to overwrite the first silently."""
        with self.assertRaises(SemanticError):
            compile_query("find code about csv limit 5 limit 7")


class PhraseRegressionTests(unittest.TestCase):
    """PY-04: quoted phrases must survive into the lexical query."""

    def test_phrase_kept_quoted_in_lexical_query(self) -> None:
        result = compile_query('find notes about "neural networks"')
        self.assertEqual(result.plan.lexical_query, '"neural networks"')
        self.assertEqual(result.websearch_query, '"neural networks"')
        self.assertEqual(result.plan.semantic_query, "neural networks")

    def test_phrase_mixed_with_words(self) -> None:
        result = compile_query('find notes about "neural networks" training')
        self.assertEqual(result.plan.lexical_query, '"neural networks" AND "training"')
        self.assertEqual(result.plan.semantic_query, "neural networks training")


class BooleanOperatorTests(unittest.TestCase):
    def test_or_and_negation_compile_to_fts5(self) -> None:
        result = compile_query("find code that parses csv OR json -excel")
        self.assertEqual(result.plan.lexical_query, '"parses" AND ("csv" OR "json") NOT "excel"')
        self.assertEqual(result.websearch_query, "parses csv or json -excel")
        self.assertEqual(result.plan.semantic_query, "parses csv json")

    def test_optimizer_records_rewrites(self) -> None:
        result = compile_query("python functions lang:python csv csv OR json csv")
        self.assertEqual(predicate_of(result), "csv")
        self.assertEqual(
            [r.rule for r in result.rewrites],
            ["idempotence", "absorption", "duplicate-filter-elimination", "implied-filter-elimination"],
        )

    def test_parentheses_are_reported_with_positions(self) -> None:
        with self.assertRaises(ParseError) as caught:
            compile_query("(csv OR json) parser")
        self.assertEqual([d.column for d in caught.exception.diagnostics], [1, 13])

    def test_all_errors_are_compiler_errors(self) -> None:
        for query in ["", "csv OR", "lang:ruby x", '"open']:
            with self.subTest(query=query), self.assertRaises(CompilerError):
                compile_query(query)


class LexerValidationRegressionTests(unittest.TestCase):
    """PY-06: control characters and multi-line quotes must be rejected."""

    def test_rejects_nul_inside_phrase(self) -> None:
        with self.assertRaises(LexicalError):
            Lexer().tokenize('find notes "a\x00b"')

    def test_rejects_control_character_outside_phrase(self) -> None:
        with self.assertRaises(LexicalError):
            Lexer().tokenize("find notes about a\x07b")

    def test_rejects_quote_spanning_lines(self) -> None:
        with self.assertRaises(LexicalError):
            Lexer().tokenize('find notes "a\nb" "c"')

    def test_allows_ordinary_whitespace(self) -> None:
        result = compile_query("find notes\tabout\nindexing")
        self.assertEqual(predicate_of(result), "indexing")


if __name__ == "__main__":
    unittest.main()
