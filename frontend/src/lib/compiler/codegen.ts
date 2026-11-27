import type { BoolIR, CodegenOutput, CompileOptions, SearchIR } from "./types";

/** Removes characters websearch_to_tsquery would interpret as syntax inside a term. */
function safeTerm(value: string): string {
  return value.replace(/["]/g, "").replace(/^-+/, "");
}

/**
 * Renders the optimised predicate in PostgreSQL `websearch_to_tsquery` syntax:
 *   juxtaposition = AND, `or` = OR, `-x` = NOT, "…" = phrase (<-> adjacency).
 * The optimiser leaves the predicate in conjunctive form (AND of terms, phrases, negations
 * and ORs of positive operands), which is exactly what this syntax can express.
 * The string is sent as a bound RPC parameter, never concatenated into SQL.
 */
export function toWebsearch(p: BoolIR): string {
  switch (p.op) {
    case "term":
      return safeTerm(p.value);
    case "phrase":
      return `"${p.value.replace(/"/g, "")}"`;
    case "not": {
      if (p.arg.op === "term" || p.arg.op === "phrase") return `-${toWebsearch(p.arg)}`;
      // De Morgan for completeness: NOT (a OR b) = -a -b. Not produced by the parser.
      if (p.arg.op === "or") return p.arg.args.map((a) => toWebsearch({ op: "not", arg: a })).join(" ");
      throw new Error("codegen: unsupported negation of a conjunction");
    }
    case "or":
      return p.args.map(toWebsearch).join(" or ");
    case "and":
      return p.args.map(toWebsearch).filter(Boolean).join(" ");
  }
}

/**
 * Code generation: the optimised IR becomes the argument object of the
 * `public.hybrid_search_rrf` RPC (supabase/migrations/20261126_search_v2.sql).
 * The embedding is computed at execution time from `embeddingText`.
 */
export function generate(ir: SearchIR, options: CompileOptions = {}): CodegenOutput {
  const get = (field: string) => ir.filters.find((f) => f.field === field)?.value ?? null;
  const mode = options.mode ?? "hybrid";
  const queryText = toWebsearch(ir.predicate);
  return {
    rpc: "hybrid_search_rrf",
    args: {
      query_text: queryText,
      match_limit: ir.limit,
      match_offset: Math.max(0, options.offset ?? 0),
      filter_kind: get("kind"),
      filter_language: get("language"),
      filter_symbol: get("symbol"),
      filter_type: get("type")?.toUpperCase() ?? null,
      rrf_k: ir.fusion.k,
      search_mode: mode,
    },
    embeddingText: mode === "lexical" || !ir.semanticText ? null : ir.semanticText,
  };
}
