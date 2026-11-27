"""Meaning-preserving IR rewrites (mirrors frontend/src/lib/compiler/optimizer.ts)."""

from dataclasses import dataclass, replace

from .ir import BoolIR, SearchIR, key_of, positive_text, print_filters, print_predicate
from .semantic import ResolvedFilter


@dataclass(frozen=True)
class Rewrite:
    rule: str
    description: str
    before: str
    after: str

    def to_dict(self) -> dict[str, str]:
        return {"rule": self.rule, "description": self.description, "before": self.before, "after": self.after}


def _map_args(p: BoolIR, f) -> BoolIR:
    if p["op"] in ("and", "or"):
        return {"op": p["op"], "args": [f(a) for a in p["args"]]}
    if p["op"] == "not":
        return {"op": "not", "arg": f(p["arg"])}
    return p


def _fold_case(p: BoolIR) -> BoolIR:
    if p["op"] in ("term", "phrase"):
        return {"op": p["op"], "value": p["value"].lower()}
    return _map_args(p, _fold_case)


def _double_negation(p: BoolIR) -> BoolIR:
    if p["op"] == "not" and p["arg"]["op"] == "not":
        return _double_negation(p["arg"]["arg"])
    return _map_args(p, _double_negation)


def _flatten(p: BoolIR) -> BoolIR:
    q = _map_args(p, _flatten)
    if q["op"] not in ("and", "or"):
        return q
    args = [x for a in q["args"] for x in (a["args"] if a["op"] == q["op"] else [a])]
    if len(args) == 1 and q["op"] == "or":
        return args[0]
    return {"op": q["op"], "args": args}


def _dedupe(p: BoolIR) -> BoolIR:
    q = _map_args(p, _dedupe)
    if q["op"] not in ("and", "or"):
        return q
    seen: set[str] = set()
    args = []
    for a in q["args"]:
        k = key_of(a)
        if k not in seen:
            seen.add(k)
            args.append(a)
    return {"op": q["op"], "args": args}


def _absorption(p: BoolIR) -> BoolIR:
    q = _map_args(p, _absorption)
    if q["op"] != "and":
        return q
    conjuncts = {key_of(a) for a in q["args"] if a["op"] != "or"}
    return {
        "op": "and",
        "args": [a for a in q["args"] if not (a["op"] == "or" and any(key_of(x) in conjuncts for x in a["args"]))],
    }


_PASSES = [
    ("case-folding", "Full-text matching is case-insensitive, so terms are lower-cased (enables the passes below).", _fold_case),
    ("double-negation", "NOT NOT x ⇒ x.", _double_negation),
    ("flatten", "Associativity: nested AND/OR of the same operator are merged; single-operand groups are unwrapped.", _flatten),
    ("idempotence", "x AND x ⇒ x, x OR x ⇒ x: duplicate operands are removed.", _dedupe),
    ("absorption", "x AND (x OR y) ⇒ x: a disjunction already implied by another conjunct is dropped.", _absorption),
    ("flatten", "Associativity: nested AND/OR of the same operator are merged; single-operand groups are unwrapped.", _flatten),
]

_ORIGIN_RANK = {"keyword": 0, "field": 1, "ui": 2}


def _dedupe_filters(filters: list[ResolvedFilter]) -> list[ResolvedFilter]:
    seen: dict[str, ResolvedFilter] = {}
    for f in filters:
        k = f"{f.field}={f.value}"
        prev = seen.get(k)
        if prev is None or _ORIGIN_RANK[f.origin] > _ORIGIN_RANK[prev.origin]:
            seen[k] = f
    return list(seen.values())


def _drop_implied_kind(filters: list[ResolvedFilter]) -> list[ResolvedFilter]:
    kind = next((f for f in filters if f.field == "kind"), None)
    if kind is None:
        return filters
    if any(f.field in {"symbol", "language", "type"} for f in filters):
        return [f for f in filters if f is not kind]
    return filters


def optimize(ir: SearchIR) -> tuple[SearchIR, list[Rewrite], list[dict[str, str]]]:
    rewrites: list[Rewrite] = []
    predicate = ir.predicate
    for rule, description, run in _PASSES:
        nxt = run(predicate)
        if key_of(nxt) != key_of(predicate):
            rewrites.append(Rewrite(rule, description, print_predicate(predicate), print_predicate(nxt)))
        predicate = nxt

    filters = ir.filters
    deduped = _dedupe_filters(filters)
    if len(deduped) != len(filters):
        rewrites.append(
            Rewrite(
                "duplicate-filter-elimination",
                "Identical constraints (e.g. 'python' and lang:python) are merged.",
                print_filters(filters),
                print_filters(deduped),
            )
        )
    filters = deduped
    pruned = _drop_implied_kind(filters)
    if len(pruned) != len(filters):
        rewrites.append(
            Rewrite(
                "implied-filter-elimination",
                "kind=code is implied by a symbol, language or code file-type filter; kind is implied by a file type.",
                print_filters(filters),
                print_filters(pruned),
            )
        )
    filters = pruned

    warnings: list[dict[str, str]] = []
    if predicate["op"] == "and":
        keys = {key_of(a) for a in predicate["args"]}
        for a in predicate["args"]:
            if a["op"] == "not" and key_of(a["arg"]) in keys:
                warnings.append(
                    {
                        "code": "O001",
                        "message": f"The keyword predicate requires and excludes '{print_predicate(a['arg'])}', "
                        "so lexical search cannot match; only semantic search can return results.",
                    }
                )
                break

    semantic_text = " ".join(dict.fromkeys(positive_text(predicate)))
    return replace(ir, predicate=predicate, filters=filters, semantic_text=semantic_text), rewrites, warnings
