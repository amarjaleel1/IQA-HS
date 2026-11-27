import { keyOf, positiveText, printFilters, printPredicate } from "./ir";
import type { BoolIR, Diagnostic, ResolvedFilter, Rewrite, SearchIR } from "./types";

/**
 * Meaning-preserving rewrites over the search IR. Each pass is a pure function; a pass that
 * changes the IR is recorded with before/after text so the workbench can show it.
 *
 * Lexical passes are sound for PostgreSQL full-text search (and SQLite FTS5), which match
 * case-insensitively and treat the predicate as a boolean formula over a chunk's lexemes.
 */

type Pass = { rule: string; description: string; run: (p: BoolIR) => BoolIR };

const mapArgs = (p: BoolIR, f: (x: BoolIR) => BoolIR): BoolIR =>
  p.op === "and" || p.op === "or" ? { op: p.op, args: p.args.map(f) } : p.op === "not" ? { op: "not", arg: f(p.arg) } : p;

const foldCase: Pass = {
  rule: "case-folding",
  description: "Full-text matching is case-insensitive, so terms are lower-cased (enables the passes below).",
  run: function fold(p) {
    if (p.op === "term" || p.op === "phrase") return { op: p.op, value: p.value.toLowerCase() };
    return mapArgs(p, fold);
  },
};

const doubleNegation: Pass = {
  rule: "double-negation",
  description: "NOT NOT x ⇒ x.",
  run: function dn(p) {
    if (p.op === "not" && p.arg.op === "not") return dn(p.arg.arg);
    return mapArgs(p, dn);
  },
};

const flatten: Pass = {
  rule: "flatten",
  description: "Associativity: nested AND/OR of the same operator are merged; single-operand groups are unwrapped.",
  run: function fl(p) {
    const q = mapArgs(p, fl);
    if (q.op !== "and" && q.op !== "or") return q;
    const args = q.args.flatMap((a) => (a.op === q.op ? a.args : [a]));
    if (args.length === 1 && q.op === "or") return args[0];
    return { op: q.op, args };
  },
};

const dedupe: Pass = {
  rule: "idempotence",
  description: "x AND x ⇒ x, x OR x ⇒ x: duplicate operands are removed.",
  run: function dd(p) {
    const q = mapArgs(p, dd);
    if (q.op !== "and" && q.op !== "or") return q;
    const seen = new Set<string>();
    const args = q.args.filter((a) => {
      const k = keyOf(a);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return { op: q.op, args };
  },
};

const absorption: Pass = {
  rule: "absorption",
  description: "x AND (x OR y) ⇒ x: a disjunction already implied by another conjunct is dropped.",
  run: function ab(p) {
    const q = mapArgs(p, ab);
    if (q.op !== "and") return q;
    const conjuncts = new Set(q.args.filter((a) => a.op !== "or").map(keyOf));
    return { op: "and", args: q.args.filter((a) => !(a.op === "or" && a.args.some((x) => conjuncts.has(keyOf(x))))) };
  },
};

const PASSES: Pass[] = [foldCase, doubleNegation, flatten, dedupe, absorption, flatten];

function dedupeFilters(filters: ResolvedFilter[]): ResolvedFilter[] {
  const seen = new Map<string, ResolvedFilter>();
  for (const f of filters) {
    const k = `${f.field}=${f.value}`;
    const prev = seen.get(k);
    // Keep the most explicit origin (ui > field > keyword) for display.
    const rank = { keyword: 0, field: 1, ui: 2 } as const;
    if (!prev || rank[f.origin] > rank[prev.origin]) seen.set(k, f);
  }
  return Array.from(seen.values());
}

/**
 * kind=code is implied by symbol/language/code type (only code chunks carry them), and a
 * file type determines its kind, so an explicit kind next to them filters nothing extra.
 */
function dropImpliedKind(filters: ResolvedFilter[]): ResolvedFilter[] {
  const kind = filters.find((f) => f.field === "kind");
  if (!kind) return filters;
  const implied = filters.some((f) => f.field === "symbol" || f.field === "language" || f.field === "type");
  return implied ? filters.filter((f) => f !== kind) : filters;
}

/** The filter part of the optimiser (also used when constraints are relaxed after a zero-hit search). */
export function optimizeFilters(filters: ResolvedFilter[]): ResolvedFilter[] {
  return dropImpliedKind(dedupeFilters(filters));
}

export type OptimizeResult = { ir: SearchIR; rewrites: Rewrite[]; diagnostics: Omit<Diagnostic, "line" | "column">[] };

export function optimize(ir: SearchIR): OptimizeResult {
  const rewrites: Rewrite[] = [];
  let predicate = ir.predicate;
  for (const pass of PASSES) {
    const next = pass.run(predicate);
    if (keyOf(next) !== keyOf(predicate)) {
      rewrites.push({ rule: pass.rule, description: pass.description, before: printPredicate(predicate), after: printPredicate(next) });
    }
    predicate = next;
  }

  let filters = ir.filters;
  const deduped = dedupeFilters(filters);
  if (deduped.length !== filters.length) {
    rewrites.push({
      rule: "duplicate-filter-elimination",
      description: "Identical constraints (e.g. 'python' and lang:python) are merged.",
      before: printFilters({ ...ir, filters }),
      after: printFilters({ ...ir, filters: deduped }),
    });
  }
  filters = deduped;
  const pruned = dropImpliedKind(filters);
  if (pruned.length !== filters.length) {
    rewrites.push({
      rule: "implied-filter-elimination",
      description: "kind=code is implied by a symbol, language or code file-type filter; kind is implied by a file type.",
      before: printFilters({ ...ir, filters }),
      after: printFilters({ ...ir, filters: pruned }),
    });
  }
  filters = pruned;

  // Contradiction detection: x AND NOT x can never match lexically.
  const diagnostics: OptimizeResult["diagnostics"] = [];
  if (predicate.op === "and") {
    const keys = new Set(predicate.args.map(keyOf));
    const contradicted = predicate.args.find((a) => a.op === "not" && keys.has(keyOf(a.arg)));
    if (contradicted) {
      diagnostics.push({
        code: "O001",
        severity: "warning",
        stage: "optimizer",
        message: `The keyword predicate requires and excludes '${printPredicate((contradicted as { arg: BoolIR }).arg)}', so lexical search cannot match; only semantic search can return results.`,
        span: { start: 0, end: 0 },
      });
    }
  }

  const semanticText = Array.from(new Set(positiveText(predicate))).join(" ");
  return { ir: { ...ir, predicate, filters, semanticText }, rewrites, diagnostics };
}
