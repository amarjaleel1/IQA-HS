import unicodedata

from .errors import Diagnostic, LexicalError, make_diagnostic, position_of
from .symbols import ACTIONS, LANGUAGES, LIMIT_WORDS, RELATIONS, TARGETS
from .tokens import Span, Token, TokenKind

_IGNORED_PUNCTUATION = frozenset(",.?!;")
_WHITESPACE = frozenset(" \t\n\r")


def _is_word_start(character: str) -> bool:
    return unicodedata.category(character)[0] in "LN" or character in "_#+"


def _is_word_continue(character: str) -> bool:
    return unicodedata.category(character)[0] in "LMN" or character in "_#+.'-"


def _is_control(character: str) -> bool:
    return character not in _WHITESPACE and unicodedata.category(character).startswith("C")


def scan(source: str) -> tuple[list[Token], list[Diagnostic]]:
    """Single-pass scanner mirroring frontend/src/lib/compiler/lexer.ts."""
    tokens: list[Token] = []
    diagnostics: list[Diagnostic] = []
    i = 0
    n = len(source)

    def push(kind: TokenKind, value: str, start: int, end: int) -> None:
        line, column = position_of(source, start)
        tokens.append(Token(kind, value, source[start:end], Span(start, end), line, column))

    def report(code: str, message: str, start: int, end: int, hint: str | None = None, severity: str = "error") -> None:
        diagnostics.append(make_diagnostic(source, code, severity, "lexer", message, Span(start, end), hint))

    while i < n:
        character = source[i]
        if character in _WHITESPACE:
            i += 1
            continue
        if _is_control(character):
            report("L001", f"Invalid control character U+{ord(character):04X}.", i, i + 1)
            i += 1
            continue
        if character == '"':
            start = i
            j = i + 1
            while j < n and source[j] not in '"\n\r':
                j += 1
            if j >= n or source[j] != '"':
                report(
                    "L002",
                    "Unterminated phrase: a quoted phrase must close on the same line.",
                    start,
                    j,
                    'Add the closing quote, e.g. "neural networks".',
                )
                i = j
                continue
            controls = [k for k in range(start + 1, j) if _is_control(source[k])]
            for k in controls:
                report("L001", f"Invalid control character U+{ord(source[k]):04X}.", k, k + 1)
            if controls:
                i = j + 1
                continue
            body = " ".join(source[start + 1 : j].split())
            if not body:
                report("L003", "Empty phrase.", start, j + 1, "Remove the empty quotes or put words between them.")
            else:
                push(TokenKind.PHRASE, body, start, j + 1)
            i = j + 1
            continue
        if character in "():":
            kind = {"(": TokenKind.LPAREN, ")": TokenKind.RPAREN, ":": TokenKind.COLON}[character]
            push(kind, character, i, i + 1)
            i += 1
            continue
        if character == "-" and i + 1 < n and (source[i + 1] == '"' or _is_word_start(source[i + 1])):
            push(TokenKind.MINUS, "-", i, i + 1)
            i += 1
            continue
        if _is_word_start(character):
            start = i
            j = i + 1
            while j < n and _is_word_continue(source[j]):
                j += 1
            while j > start + 1 and source[j - 1] in ".'-":
                j -= 1
            lexeme = source[start:j]
            lower = lexeme.lower()
            if j < n and source[j] == ":":
                push(TokenKind.FIELD, lower, start, j)
            elif lexeme.isascii() and lexeme.isdigit():
                push(TokenKind.NUMBER, lexeme, start, j)
            elif lower == "or":
                push(TokenKind.OR, "or", start, j)
            elif lower == "and":
                push(TokenKind.AND, "and", start, j)
            elif lexeme == "NOT":
                push(TokenKind.NOT, "not", start, j)
            elif lower in ACTIONS:
                push(TokenKind.ACTION, lower, start, j)
            elif lower in TARGETS:
                push(TokenKind.TARGET, TARGETS[lower], start, j)
            elif lower in LANGUAGES:
                push(TokenKind.LANGUAGE, LANGUAGES[lower], start, j)
            elif lower in RELATIONS:
                push(TokenKind.RELATION, lower, start, j)
            elif lower in LIMIT_WORDS:
                push(TokenKind.LIMIT, lower, start, j)
            else:
                push(TokenKind.WORD, lexeme, start, j)
            i = j
            continue
        if character in _IGNORED_PUNCTUATION or character in "-'":
            i += 1
            continue
        report("L004", f"Unexpected character '{character}' was ignored.", i, i + 1, severity="warning")
        i += 1

    line, column = position_of(source, n)
    tokens.append(Token(TokenKind.EOF, "", "", Span(n, n), line, column))
    return tokens, diagnostics


class Lexer:
    """Compatibility wrapper: raises LexicalError when the scan reports an error."""

    def tokenize(self, source: str) -> list[Token]:
        if not isinstance(source, str):
            raise LexicalError([make_diagnostic("", "L000", "error", "lexer", "Query must be text.", Span(0, 0))])
        tokens, diagnostics = scan(source)
        if any(d.severity == "error" for d in diagnostics):
            raise LexicalError(diagnostics)
        return tokens
