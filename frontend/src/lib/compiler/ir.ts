import type { BoolIR, ExprNode, SearchIR, SemanticModel } from "./types";

export const DEFAULT_RRF_K = 60;

function lowerExpr(expr: ExprNode): BoolIR {
  switch (expr.kind) {
    case "Term":
      return { op: "term", value: expr.text };
    case "Phrase":
      return { op: "phrase", value: expr.text };
    case "Not":
      return { op: "not", arg: lowerExpr(expr.operand) };
    case "Or":
      return { op: "or", args: expr.operands.map(lowerExpr) };
  }
}

/** Positive search text for the embedding model: terms/phrases not under a negation. */
export function positiveText(p: BoolIR): string[] {
  switch (p.op) {
    case "term":
    case "phrase":
      return [p.value];
    case "not":
      return [];
    case "and":
    case "or":
      return p.args.flatMap(positiveText);
  }
}

/**
 * Lowers the validated AST into the backend-independent search IR. This is a direct
 * translation (the body is an implicit AND of clauses); simplification is the optimizer's
 * job, so the unoptimised IR may contain duplicates and redundant filters.
 */
export function lower(model: SemanticModel, rrfK = DEFAULT_RRF_K): SearchIR {
  const predicate: BoolIR = { op: "and", args: model.body.map(lowerExpr) };
  return {
    op: "HYBRID_SEARCH",
    filters: model.filters.map((f) => ({ ...f })),
    predicate,
    semanticText: positiveText(predicate).join(" "),
    limit: model.limit,
    fusion: { method: "rrf", k: rrfK },
  };
}

/** Compact, readable form used by the workbench and in rewrite logs. */
export function printPredicate(p: BoolIR): string {
  switch (p.op) {
    case "term":
      return p.value;
    case "phrase":
      return `"${p.value}"`;
    case "not":
      return `NOT ${p.arg.op === "and" || p.arg.op === "or" ? `(${printPredicate(p.arg)})` : printPredicate(p.arg)}`;
    case "and":
      return p.args.length === 0 ? "TRUE" : p.args.map((a) => (a.op === "or" ? `(${printPredicate(a)})` : printPredicate(a))).join(" AND ");
    case "or":
      return p.args.map(printPredicate).join(" OR ");
  }
}

export function printFilters(ir: SearchIR): string {
  return ir.filters.length === 0 ? "∅" : ir.filters.map((f) => `${f.field}=${f.value}`).join(", ");
}

/** Structural key used for equality in optimizer passes. */
export function keyOf(p: BoolIR): string {
  switch (p.op) {
    case "term":
      return `t:${p.value}`;
    case "phrase":
      return `p:${p.value}`;
    case "not":
      return `!(${keyOf(p.arg)})`;
    case "and":
    case "or":
      return `${p.op}(${p.args.map(keyOf).join(",")})`;
  }
}
