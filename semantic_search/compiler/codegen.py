"""Code generation from the optimised SearchIR.

* `to_websearch` renders PostgreSQL `websearch_to_tsquery` syntax (the web app's backend);
  it is implemented here as well so both compilers can be checked against the same fixtures.
* `to_fts5` renders an SQLite FTS5 MATCH expression for the local engine.
"""

import re

from .ir import BoolIR, QueryIR, SearchIR

_FILTER_COLUMNS = {"kind": "content_kind", "language": "language", "symbol": "symbol_kind", "type": "source_type"}
# The local index stores the language name as source_type for code files.
_SOURCE_TYPES = {"py": "python", "js": "javascript", "jsx": "javascript", "ts": "typescript", "tsx": "typescript"}


def to_websearch(p: BoolIR) -> str:
    op = p["op"]
    if op == "term":
        return re.sub(r"^-+", "", p["value"].replace('"', ""))
    if op == "phrase":
        return '"' + p["value"].replace('"', "") + '"'
    if op == "not":
        if p["arg"]["op"] in ("term", "phrase"):
            return "-" + to_websearch(p["arg"])
        if p["arg"]["op"] == "or":
            return " ".join(to_websearch({"op": "not", "arg": a}) for a in p["arg"]["args"])
        raise ValueError("codegen: unsupported negation of a conjunction")
    if op == "or":
        return " or ".join(to_websearch(a) for a in p["args"])
    return " ".join(x for x in (to_websearch(a) for a in p["args"]) if x)


def _fts5_string(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def to_fts5(p: BoolIR) -> str:
    """FTS5 has binary NOT only, so negations are emitted as `positives NOT (n1 OR n2)`."""
    op = p["op"]
    if op in ("term", "phrase"):
        return _fts5_string(p["value"])
    if op == "or":
        return "(" + " OR ".join(to_fts5(a) for a in p["args"]) + ")"
    if op == "not":
        raise ValueError("codegen: a negation must be a conjunct")
    positives = [a for a in p["args"] if a["op"] != "not"]
    negatives = [a["arg"] for a in p["args"] if a["op"] == "not"]
    expression = " AND ".join(to_fts5(a) for a in positives)
    if negatives:
        excluded = " OR ".join(to_fts5(n) for n in negatives)
        expression = f"{expression} NOT ({excluded})" if len(negatives) > 1 else f"{expression} NOT {excluded}"
    return expression


def generate(ir: SearchIR) -> QueryIR:
    """Retrieval plan for semantic_search.retrieval (SQLite FTS5 + FAISS)."""
    filters: dict[str, str] = {}
    for f in ir.filters:
        value = _SOURCE_TYPES.get(f.value, f.value) if f.field == "type" else f.value
        filters[_FILTER_COLUMNS[f.field]] = value
    return QueryIR(
        operation=ir.op,
        filters=filters,
        lexical_query=to_fts5(ir.predicate),
        semantic_query=ir.semantic_text,
        limit=ir.limit,
        fusion=str(ir.fusion["method"]),
    )
