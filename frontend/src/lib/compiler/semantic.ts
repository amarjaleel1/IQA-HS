import { makeDiagnostic } from "./diagnostics";
import { LANGUAGES } from "./lexer";
import type {
  CompileOptions,
  Diagnostic,
  ExprNode,
  FilterField,
  FilterOrigin,
  QueryNode,
  ResolvedFilter,
  SemanticModel,
  Span,
} from "./types";

/** Field names accepted in `field:value` filters (aliases map to the canonical field). */
export const FIELD_ALIASES: ReadonlyMap<string, FilterField> = new Map([
  ["lang", "language"],
  ["language", "language"],
  ["kind", "kind"],
  ["type", "type"],
  ["ext", "type"],
  ["symbol", "symbol"],
]);

export const FIELD_VALUES: Record<FilterField, readonly string[]> = {
  kind: ["code", "document"],
  language: ["python", "javascript", "java", "typescript"],
  symbol: ["function", "class"],
  type: ["pdf", "docx", "txt", "py", "js", "jsx", "ts", "tsx", "java"],
};

const DOCUMENT_TYPES = new Set(["pdf", "docx", "txt"]);
const TYPE_LANGUAGE: Record<string, string> = {
  py: "python",
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  java: "java",
};

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 100;

export type SemanticResult = { model: SemanticModel | null; diagnostics: Diagnostic[] };

function normalizeValue(field: FilterField, raw: string): string {
  const v = raw.toLowerCase();
  if (field === "language") return LANGUAGES.get(v) ?? v;
  if (field === "kind") return v === "documents" || v === "doc" || v === "docs" ? "document" : v;
  if (field === "symbol") return v === "functions" || v === "method" || v === "methods" ? "function" : v === "classes" ? "class" : v;
  if (field === "type") return v.replace(/^\./, "");
  return v;
}

function hasPositive(expr: ExprNode): boolean {
  switch (expr.kind) {
    case "Term":
    case "Phrase":
      return true;
    case "Not":
      return false;
    case "Or":
      return expr.operands.some(hasPositive);
  }
}

/**
 * Checks the AST against the search schema and resolves every constraint into a
 * (field, value) pair with its origin:
 *   - field names and values are validated against the RPC's filter columns;
 *   - keyword qualifiers ("python functions") become language/kind/symbol constraints;
 *   - conflicting constraints are errors (they could never match anything);
 *   - limits are range-checked; a query needs at least one positive search term.
 */
export function analyze(ast: QueryNode, source: string, options: CompileOptions = {}): SemanticResult {
  const diagnostics: Diagnostic[] = [];
  const filters: ResolvedFilter[] = [];
  const error = (code: string, message: string, span: Span, hint?: string) =>
    diagnostics.push(makeDiagnostic(source, { code, severity: "error", stage: "semantic", message, span, hint }));
  const warn = (code: string, message: string, span: Span, hint?: string) =>
    diagnostics.push(makeDiagnostic(source, { code, severity: "warning", stage: "semantic", message, span, hint }));

  const add = (field: FilterField, value: string, origin: FilterOrigin, span: Span | null) =>
    filters.push({ field, value, origin, span });

  // Keyword qualifiers.
  const specificTargets = ast.targets.filter((t) => t.value !== "file");
  for (const t of specificTargets) {
    if (t.value === "document") add("kind", "document", "keyword", t.span);
    else if (t.value === "code") add("kind", "code", "keyword", t.span);
    else {
      add("kind", "code", "keyword", t.span);
      add("symbol", t.value, "keyword", t.span);
    }
  }
  for (const l of ast.languages) add("language", l.value, "keyword", l.span);

  // Explicit field:value filters.
  for (const f of ast.filters) {
    const field = FIELD_ALIASES.get(f.field.value);
    if (!field) {
      error("S001", `Unknown filter field '${f.field.value}'.`, f.field.span, "Supported fields: lang, kind, type, symbol.");
      continue;
    }
    const value = normalizeValue(field, f.value.value);
    if (!FIELD_VALUES[field].includes(value)) {
      error("S002", `'${f.value.value}' is not a valid ${field}.`, f.value.span, `Allowed: ${FIELD_VALUES[field].join(", ")}.`);
      continue;
    }
    add(field, value, "field", f.span);
  }

  // UI filters are compiled like any other constraint, so conflicts are reported too.
  const ui = options.uiFilters ?? {};
  if (ui.kind && ui.kind !== "all") add("kind", ui.kind.toLowerCase(), "ui", null);
  if (ui.type && ui.type.toUpperCase() !== "ALL") add("type", ui.type.toLowerCase(), "ui", null);
  if (ui.language) add("language", normalizeValue("language", ui.language), "ui", null);

  // Implied constraints for consistency checks: a file type determines kind and language.
  const derived: ResolvedFilter[] = [];
  for (const f of filters) {
    if (f.field === "type") {
      derived.push({ field: "kind", value: DOCUMENT_TYPES.has(f.value) ? "document" : "code", origin: f.origin, span: f.span });
      if (TYPE_LANGUAGE[f.value]) derived.push({ field: "language", value: TYPE_LANGUAGE[f.value], origin: f.origin, span: f.span });
    }
    if (f.field === "symbol" || f.field === "language") {
      derived.push({ field: "kind", value: "code", origin: f.origin, span: f.span });
    }
  }

  const describe = (f: ResolvedFilter) =>
    f.origin === "ui" ? `the ${f.field} filter selected in the search panel (${f.value})` : `'${source.slice(f.span!.start, f.span!.end)}'`;
  const firstSpan = (...fs: ResolvedFilter[]) => fs.find((f) => f.span)?.span ?? { start: 0, end: source.length };

  for (const field of ["kind", "language", "symbol", "type"] as FilterField[]) {
    const all = [...filters, ...derived].filter((f) => f.field === field);
    const distinct = Array.from(new Set(all.map((f) => f.value)));
    if (distinct.length > 1) {
      const a = all.find((f) => f.value === distinct[0])!;
      const b = all.find((f) => f.value === distinct[1])!;
      error(
        "S004",
        `Conflicting constraints: ${describe(a)} requires ${field} ${a.value} but ${describe(b)} requires ${field} ${b.value}.`,
        firstSpan(b, a),
        field === "kind"
          ? "Programming-language, symbol and code file-type filters only apply to source code."
          : "A chunk has exactly one value for each field."
      );
    }
  }

  // Limits.
  if (ast.limits.length > 1) {
    error("S007", "'limit' may appear only once.", ast.limits[1].span);
  }
  let limit = options.pageSize ?? DEFAULT_LIMIT;
  if (ast.limits.length > 0) {
    limit = ast.limits[0].value;
    if (limit < 1 || limit > MAX_LIMIT) {
      error("S008", `Limit ${limit} is out of range.`, ast.limits[0].span, `Use a value from 1 to ${MAX_LIMIT}.`);
    }
  }

  // Search terms.
  if (ast.body.length === 0) {
    error("S009", "The query has no search terms.", { start: 0, end: source.length }, "Add descriptive words, e.g. find Python functions that process CSV files.");
  } else if (!ast.body.some(hasPositive)) {
    error("S010", "The query only excludes terms; add at least one term to search for.", ast.body[0].span);
  }
  for (const expr of ast.body) {
    if (expr.kind === "Or") {
      for (const op of expr.operands) {
        if (op.kind === "Not") {
          error("S011", "A negated term cannot be an alternative inside OR.", op.span, "`a OR -b` would match almost every chunk; negate outside the OR instead.");
        }
      }
    }
  }

  if (ast.targets.some((t) => t.value === "file") && specificTargets.length === 0) {
    warn("S012", "'files' does not restrict the search; all indexed files are searched.", ast.targets.find((t) => t.value === "file")!.span, "Use kind:code or kind:document to restrict it.");
  }

  const hasErrors = diagnostics.some((d) => d.severity === "error");
  return {
    model: hasErrors ? null : { action: ast.action?.value ?? "find", filters, limit, body: ast.body },
    diagnostics,
  };
}
