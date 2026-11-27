from dataclasses import dataclass, field

from .ast_nodes import Expr, Not, Or, Phrase, QueryAST, Term
from .errors import Diagnostic, SemanticError, make_diagnostic
from .symbols import (
    DEFAULT_LIMIT,
    DOCUMENT_TYPES,
    FIELD_ALIASES,
    FIELD_VALUES,
    LANGUAGES,
    MAX_LIMIT,
    TYPE_LANGUAGE,
)
from .tokens import Span


@dataclass(frozen=True)
class ResolvedFilter:
    field: str  # kind | language | symbol | type
    value: str
    origin: str  # keyword | field | ui
    span: Span | None

    def to_dict(self) -> dict[str, object]:
        return {
            "field": self.field,
            "value": self.value,
            "origin": self.origin,
            "span": self.span.to_dict() if self.span else None,
        }


@dataclass
class SemanticModel:
    action: str
    filters: list[ResolvedFilter]
    limit: int
    body: list[Expr] = field(default_factory=list)


def _normalize(field_name: str, raw: str) -> str:
    value = raw.lower()
    if field_name == "language":
        return LANGUAGES.get(value, value)
    if field_name == "kind":
        return "document" if value in {"documents", "doc", "docs"} else value
    if field_name == "symbol":
        if value in {"functions", "method", "methods"}:
            return "function"
        return "class" if value == "classes" else value
    if field_name == "type":
        return value.lstrip(".")
    return value


def _has_positive(expr: Expr) -> bool:
    if isinstance(expr, (Term, Phrase)):
        return True
    if isinstance(expr, Not):
        return False
    return any(_has_positive(o) for o in expr.operands)


def analyze(
    ast: QueryAST,
    source: str,
    ui_filters: dict[str, str | None] | None = None,
    page_size: int | None = None,
) -> tuple[SemanticModel | None, list[Diagnostic]]:
    """Mirrors frontend/src/lib/compiler/semantic.ts."""
    diagnostics: list[Diagnostic] = []
    filters: list[ResolvedFilter] = []

    def error(code: str, message: str, span: Span, hint: str | None = None) -> None:
        diagnostics.append(make_diagnostic(source, code, "error", "semantic", message, span, hint))

    def warn(code: str, message: str, span: Span, hint: str | None = None) -> None:
        diagnostics.append(make_diagnostic(source, code, "warning", "semantic", message, span, hint))

    specific = [t for t in ast.targets if t.value != "file"]
    for t in specific:
        if t.value == "document":
            filters.append(ResolvedFilter("kind", "document", "keyword", t.span))
        elif t.value == "code":
            filters.append(ResolvedFilter("kind", "code", "keyword", t.span))
        else:
            filters.append(ResolvedFilter("kind", "code", "keyword", t.span))
            filters.append(ResolvedFilter("symbol", str(t.value), "keyword", t.span))
    for language in ast.languages:
        filters.append(ResolvedFilter("language", str(language.value), "keyword", language.span))

    for f in ast.filters:
        field_name = FIELD_ALIASES.get(str(f.field.value))
        if field_name is None:
            error("S001", f"Unknown filter field '{f.field.value}'.", f.field.span, "Supported fields: lang, kind, type, symbol.")
            continue
        value = _normalize(field_name, str(f.value.value))
        if value not in FIELD_VALUES[field_name]:
            error(
                "S002",
                f"'{f.value.value}' is not a valid {field_name}.",
                f.value.span,
                f"Allowed: {', '.join(FIELD_VALUES[field_name])}.",
            )
            continue
        filters.append(ResolvedFilter(field_name, value, "field", f.span))

    ui = ui_filters or {}
    if ui.get("kind") and ui["kind"] != "all":
        filters.append(ResolvedFilter("kind", ui["kind"].lower(), "ui", None))
    if ui.get("type") and ui["type"].upper() != "ALL":
        filters.append(ResolvedFilter("type", ui["type"].lower(), "ui", None))
    if ui.get("language"):
        filters.append(ResolvedFilter("language", _normalize("language", ui["language"]), "ui", None))

    derived: list[ResolvedFilter] = []
    for f in filters:
        if f.field == "type":
            derived.append(ResolvedFilter("kind", "document" if f.value in DOCUMENT_TYPES else "code", f.origin, f.span))
            if f.value in TYPE_LANGUAGE:
                derived.append(ResolvedFilter("language", TYPE_LANGUAGE[f.value], f.origin, f.span))
        if f.field in {"symbol", "language"}:
            derived.append(ResolvedFilter("kind", "code", f.origin, f.span))

    def describe(f: ResolvedFilter) -> str:
        if f.origin == "ui":
            return f"the {f.field} filter selected in the search panel ({f.value})"
        return f"'{source[f.span.start:f.span.end]}'"

    for field_name in ("kind", "language", "symbol", "type"):
        every = [f for f in filters + derived if f.field == field_name]
        distinct = list(dict.fromkeys(f.value for f in every))
        if len(distinct) > 1:
            a = next(f for f in every if f.value == distinct[0])
            b = next(f for f in every if f.value == distinct[1])
            span = next((f.span for f in (b, a) if f.span), Span(0, len(source)))
            error(
                "S004",
                f"Conflicting constraints: {describe(a)} requires {field_name} {a.value} "
                f"but {describe(b)} requires {field_name} {b.value}.",
                span,
                "Programming-language, symbol and code file-type filters only apply to source code."
                if field_name == "kind"
                else "A chunk has exactly one value for each field.",
            )

    if len(ast.limits) > 1:
        error("S007", "'limit' may appear only once.", ast.limits[1].span)
    limit = page_size if page_size is not None else DEFAULT_LIMIT
    if ast.limits:
        limit = int(ast.limits[0].value)
        if limit < 1 or limit > MAX_LIMIT:
            error("S008", f"Limit {limit} is out of range.", ast.limits[0].span, f"Use a value from 1 to {MAX_LIMIT}.")

    if not ast.body:
        error(
            "S009",
            "The query has no search terms.",
            Span(0, len(source)),
            "Add descriptive words, e.g. find Python functions that process CSV files.",
        )
    elif not any(_has_positive(e) for e in ast.body):
        error("S010", "The query only excludes terms; add at least one term to search for.", ast.body[0].span)
    for expr in ast.body:
        if isinstance(expr, Or):
            for operand in expr.operands:
                if isinstance(operand, Not):
                    error(
                        "S011",
                        "A negated term cannot be an alternative inside OR.",
                        operand.span,
                        "`a OR -b` would match almost every chunk; negate outside the OR instead.",
                    )

    file_targets = [t for t in ast.targets if t.value == "file"]
    if file_targets and not specific:
        warn(
            "S012",
            "'files' does not restrict the search; all indexed files are searched.",
            file_targets[0].span,
            "Use kind:code or kind:document to restrict it.",
        )

    if any(d.severity == "error" for d in diagnostics):
        return None, diagnostics
    action = str(ast.action.value) if ast.action else "find"
    return SemanticModel(action, filters, limit, list(ast.body)), diagnostics


class SemanticAnalyzer:
    """Compatibility wrapper: raises SemanticError when analysis reports an error."""

    def analyze(self, ast: QueryAST) -> SemanticModel:
        model, diagnostics = analyze(ast, ast.source_text)
        if model is None:
            raise SemanticError(diagnostics)
        return model
