from dataclasses import dataclass, field
from typing import Union

from .tokens import Span


@dataclass(frozen=True)
class Located:
    value: object
    span: Span

    def to_dict(self) -> dict[str, object]:
        return {"value": self.value, "span": self.span.to_dict()}


@dataclass(frozen=True)
class Term:
    text: str
    span: Span


@dataclass(frozen=True)
class Phrase:
    text: str
    span: Span


@dataclass(frozen=True)
class Not:
    operand: "Expr"
    span: Span


@dataclass(frozen=True)
class Or:
    operands: tuple["Expr", ...]
    span: Span


Expr = Union[Term, Phrase, Not, Or]


@dataclass(frozen=True)
class Filter:
    field: Located
    value: Located
    span: Span


@dataclass
class QueryAST:
    """Root node; same shape as QueryNode in frontend/src/lib/compiler/types.ts."""

    source_text: str
    action: Located | None = None
    targets: list[Located] = field(default_factory=list)
    languages: list[Located] = field(default_factory=list)
    filters: list[Filter] = field(default_factory=list)
    limits: list[Located] = field(default_factory=list)
    body: list[Expr] = field(default_factory=list)

    def to_dict(self) -> dict[str, object]:
        return {
            "kind": "Query",
            "action": self.action.to_dict() if self.action else None,
            "targets": [t.to_dict() for t in self.targets],
            "languages": [l.to_dict() for l in self.languages],
            "filters": [
                {"field": f.field.to_dict(), "value": f.value.to_dict(), "span": f.span.to_dict()}
                for f in self.filters
            ],
            "limits": [l.to_dict() for l in self.limits],
            "body": [expr_to_dict(e) for e in self.body],
        }


def expr_to_dict(expr: Expr) -> dict[str, object]:
    if isinstance(expr, Term):
        return {"kind": "Term", "text": expr.text, "span": expr.span.to_dict()}
    if isinstance(expr, Phrase):
        return {"kind": "Phrase", "text": expr.text, "span": expr.span.to_dict()}
    if isinstance(expr, Not):
        return {"kind": "Not", "operand": expr_to_dict(expr.operand), "span": expr.span.to_dict()}
    return {"kind": "Or", "operands": [expr_to_dict(o) for o in expr.operands], "span": expr.span.to_dict()}
