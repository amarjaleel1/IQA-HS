from .ast_nodes import Filter, Located, Not, Or, Phrase, QueryAST, Term
from .errors import Diagnostic, ParseError, make_diagnostic
from .tokens import Span, Token, TokenKind

_TERMLIKE = frozenset(
    {
        TokenKind.WORD,
        TokenKind.NUMBER,
        TokenKind.ACTION,
        TokenKind.TARGET,
        TokenKind.LANGUAGE,
        TokenKind.RELATION,
        TokenKind.LIMIT,
    }
)
_UNARY_START = _TERMLIKE | {TokenKind.PHRASE, TokenKind.MINUS, TokenKind.NOT}


def parse_tokens(tokens: list[Token], source: str) -> tuple[QueryAST, list[Diagnostic]]:
    """Recursive-descent parser; grammar and behaviour mirror frontend/src/lib/compiler/parser.ts."""
    diagnostics: list[Diagnostic] = []
    pos = 0
    ast = QueryAST(source_text=source)

    def peek(offset: int = 0) -> Token:
        return tokens[min(pos + offset, len(tokens) - 1)]

    def advance() -> Token:
        nonlocal pos
        token = tokens[pos]
        pos += 1
        return token

    def error(code: str, message: str, span: Span, hint: str | None = None) -> None:
        diagnostics.append(make_diagnostic(source, code, "error", "parser", message, span, hint))

    def parse_primary():
        token = peek()
        if token.kind == TokenKind.PHRASE:
            advance()
            return Phrase(token.value, token.span)
        if token.kind in _TERMLIKE:
            advance()
            return Term(token.lexeme, token.span)
        return None

    def parse_unary():
        ops: list[Token] = []
        while peek().kind in (TokenKind.NOT, TokenKind.MINUS):
            ops.append(advance())
        primary = parse_primary()
        if primary is None:
            if ops:
                op = ops[-1]
                error(
                    "P002",
                    f"'{op.lexeme}' must be followed by a term or phrase.",
                    op.span,
                    'Example: csv -excel or csv NOT "excel export".',
                )
            return None
        node = primary
        for op in reversed(ops):
            node = Not(node, Span(op.span.start, node.span.end))
        return node

    def parse_disjunction():
        first = parse_unary()
        if first is None:
            return None
        operands = [first]
        while peek().kind == TokenKind.OR:
            or_token = advance()
            if peek().kind not in _UNARY_START:
                error("P001", "'OR' needs a term on both sides.", or_token.span, "Example: csv OR json.")
                break
            nxt = parse_unary()
            if nxt is not None:
                operands.append(nxt)
        if len(operands) == 1:
            return first
        return Or(tuple(operands), Span(operands[0].span.start, operands[-1].span.end))

    def parse_filter() -> None:
        field = advance()
        colon = advance()
        value = peek()
        if value.kind == TokenKind.PHRASE or value.kind in _TERMLIKE:
            advance()
            text = value.value if value.kind == TokenKind.PHRASE else value.lexeme
            ast.filters.append(
                Filter(
                    Located(field.value, field.span),
                    Located(text.lower(), value.span),
                    Span(field.span.start, value.span.end),
                )
            )
        else:
            error(
                "P003",
                f"Filter '{field.lexeme}:' is missing a value.",
                Span(field.span.start, colon.span.end),
                f"Example: {field.lexeme}:python.",
            )

    if peek().kind == TokenKind.ACTION:
        token = advance()
        ast.action = Located(token.value, token.span)

    in_prefix = True
    clauses = 0
    while peek().kind != TokenKind.EOF:
        token = peek()
        if in_prefix and token.kind == TokenKind.TARGET:
            advance()
            ast.targets.append(Located(token.value, token.span))
            continue
        if in_prefix and token.kind == TokenKind.LANGUAGE:
            advance()
            ast.languages.append(Located(token.value, token.span))
            continue
        if token.kind == TokenKind.FIELD:
            parse_filter()
            clauses += 1
            continue
        if token.kind == TokenKind.LIMIT and peek(1).kind == TokenKind.NUMBER:
            advance()
            number = advance()
            ast.limits.append(Located(int(number.value), Span(token.span.start, number.span.end)))
            clauses += 1
            continue
        if token.kind == TokenKind.RELATION:
            advance()
            in_prefix = False
            continue
        if token.kind == TokenKind.AND:
            advance()
            # "documents and functions": a conjunction between prefix qualifiers is fine.
            has_left = clauses > 0 or bool(ast.targets) or bool(ast.languages)
            if not has_left or peek().kind in (TokenKind.EOF, TokenKind.OR, TokenKind.AND):
                error("P005", "'AND' needs a term on both sides.", token.span)
            continue
        if token.kind == TokenKind.OR:
            advance()
            error("P001", "'OR' needs a term on both sides.", token.span, "Example: csv OR json.")
            continue
        if token.kind in (TokenKind.LPAREN, TokenKind.RPAREN):
            advance()
            error(
                "P004",
                "Grouping with parentheses is not supported.",
                token.span,
                "Juxtaposition means AND and binds weaker than OR: `parse csv OR json` = parse AND (csv OR json).",
            )
            continue
        if token.kind == TokenKind.COLON:
            advance()
            error("P003", "':' must follow a field name such as lang, kind, type or symbol.", token.span)
            continue
        if token.kind in _UNARY_START:
            in_prefix = False
            before = pos
            expr = parse_disjunction()
            if expr is not None:
                ast.body.append(expr)
                clauses += 1
            elif pos == before:
                advance()
            continue
        advance()

    return ast, diagnostics


class Parser:
    """Compatibility wrapper: raises ParseError when parsing reports an error."""

    def parse(self, tokens: list[Token], source_text: str) -> QueryAST:
        ast, diagnostics = parse_tokens(tokens, source_text)
        if any(d.severity == "error" for d in diagnostics):
            raise ParseError(diagnostics)
        return ast
