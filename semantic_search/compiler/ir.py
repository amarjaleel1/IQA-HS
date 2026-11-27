"""Backend-independent search IR (mirrors frontend/src/lib/compiler/ir.ts) and the
retrieval plan (`QueryIR`) consumed by the local SQLite/FAISS engine."""

from dataclasses import asdict, dataclass, field

from .ast_nodes import Expr, Not, Or, Phrase, Term
from .semantic import ResolvedFilter, SemanticModel
from .symbols import DEFAULT_RRF_K

# BoolIR is a JSON-shaped dict so it serialises identically to the TypeScript IR:
#   {"op": "and"|"or", "args": [...]} | {"op": "not", "arg": ...} | {"op": "term"|"phrase", "value": str}
BoolIR = dict


@dataclass
class SearchIR:
    op: str
    filters: list[ResolvedFilter]
    predicate: BoolIR
    semantic_text: str
    limit: int
    fusion: dict[str, object] = field(default_factory=lambda: {"method": "rrf", "k": DEFAULT_RRF_K})

    def to_dict(self) -> dict[str, object]:
        return {
            "op": self.op,
            "filters": [f.to_dict() for f in self.filters],
            "predicate": self.predicate,
            "semanticText": self.semantic_text,
            "limit": self.limit,
            "fusion": self.fusion,
        }


@dataclass(frozen=True)
class QueryIR:
    """Retrieval plan for the local engine (code generation target for SQLite FTS5)."""

    operation: str
    filters: dict[str, str]
    lexical_query: str  # SQLite FTS5 MATCH expression
    semantic_query: str
    limit: int
    fusion: str

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


def _lower_expr(expr: Expr) -> BoolIR:
    if isinstance(expr, Term):
        return {"op": "term", "value": expr.text}
    if isinstance(expr, Phrase):
        return {"op": "phrase", "value": expr.text}
    if isinstance(expr, Not):
        return {"op": "not", "arg": _lower_expr(expr.operand)}
    assert isinstance(expr, Or)
    return {"op": "or", "args": [_lower_expr(o) for o in expr.operands]}


def positive_text(p: BoolIR) -> list[str]:
    if p["op"] in ("term", "phrase"):
        return [p["value"]]
    if p["op"] == "not":
        return []
    return [text for arg in p["args"] for text in positive_text(arg)]


def lower(model: SemanticModel, rrf_k: int = DEFAULT_RRF_K) -> SearchIR:
    predicate = {"op": "and", "args": [_lower_expr(e) for e in model.body]}
    return SearchIR(
        op="HYBRID_SEARCH",
        filters=list(model.filters),
        predicate=predicate,
        semantic_text=" ".join(positive_text(predicate)),
        limit=model.limit,
        fusion={"method": "rrf", "k": rrf_k},
    )


def print_predicate(p: BoolIR) -> str:
    op = p["op"]
    if op == "term":
        return p["value"]
    if op == "phrase":
        return f'"{p["value"]}"'
    if op == "not":
        inner = print_predicate(p["arg"])
        return f"NOT ({inner})" if p["arg"]["op"] in ("and", "or") else f"NOT {inner}"
    if op == "and":
        if not p["args"]:
            return "TRUE"
        return " AND ".join(f"({print_predicate(a)})" if a["op"] == "or" else print_predicate(a) for a in p["args"])
    return " OR ".join(print_predicate(a) for a in p["args"])


def print_filters(filters: list[ResolvedFilter]) -> str:
    return ", ".join(f"{f.field}={f.value}" for f in filters) if filters else "∅"


def key_of(p: BoolIR) -> str:
    op = p["op"]
    if op == "term":
        return f"t:{p['value']}"
    if op == "phrase":
        return f"p:{p['value']}"
    if op == "not":
        return f"!({key_of(p['arg'])})"
    return f"{op}({','.join(key_of(a) for a in p['args'])})"
