/**
 * Shared types of the query compiler. The language is specified in docs/GRAMMAR.md.
 * Offsets are UTF-16 code-unit offsets into the source query (what JS strings index),
 * lines/columns are 1-based.
 */

export type Span = { start: number; end: number };

export type Stage = "lexer" | "parser" | "semantic" | "ir" | "optimizer" | "codegen";

export type Severity = "error" | "warning";

export type Diagnostic = {
  code: string;
  severity: Severity;
  stage: Stage;
  message: string;
  span: Span;
  line: number;
  column: number;
  hint?: string;
};

/* ---------------------------------------------------------------- lexer */

export type TokenKind =
  | "ACTION" // find, show, search, locate, get, list, fetch
  | "TARGET" // functions, classes, code, files, documents, notes, …
  | "LANGUAGE" // python, py, javascript, js, java, typescript, ts
  | "RELATION" // that, which, about, with, for, …
  | "LIMIT" // limit, top, first
  | "FIELD" // name before ':' in lang:python
  | "COLON"
  | "OR" // OR / or
  | "AND" // AND / and (explicit conjunction; juxtaposition already means AND)
  | "NOT" // NOT (upper case only)
  | "MINUS" // leading '-' of a term
  | "LPAREN"
  | "RPAREN"
  | "NUMBER"
  | "WORD"
  | "PHRASE"
  | "EOF";

export type Token = {
  kind: TokenKind;
  /** Normalised value (lower-cased keyword, canonical language/target, phrase body). */
  value: string;
  /** Exact source text. */
  lexeme: string;
  span: Span;
  line: number;
  column: number;
};

/* ---------------------------------------------------------------- AST */

export type Located<T> = { value: T; span: Span };

export type TermNode = { kind: "Term"; text: string; span: Span };
export type PhraseNode = { kind: "Phrase"; text: string; span: Span };
export type NotNode = { kind: "Not"; operand: ExprNode; span: Span };
export type OrNode = { kind: "Or"; operands: ExprNode[]; span: Span };
export type ExprNode = TermNode | PhraseNode | NotNode | OrNode;

export type FilterNode = {
  kind: "Filter";
  field: Located<string>;
  value: Located<string>;
  span: Span;
};

export type QueryNode = {
  kind: "Query";
  action: Located<string> | null;
  /** Keyword qualifiers from the query prefix ("python functions"). */
  targets: Located<string>[];
  languages: Located<string>[];
  filters: FilterNode[];
  limits: Located<number>[];
  /** Implicit conjunction of clauses. */
  body: ExprNode[];
  span: Span;
};

/* ---------------------------------------------------------------- semantic model */

export type FilterField = "kind" | "language" | "symbol" | "type";

/** Where a constraint came from: a prefix keyword, an explicit field:value, or the UI. */
export type FilterOrigin = "keyword" | "field" | "ui";

export type ResolvedFilter = {
  field: FilterField;
  value: string;
  origin: FilterOrigin;
  span: Span | null;
};

export type SemanticModel = {
  action: string;
  filters: ResolvedFilter[];
  limit: number;
  body: ExprNode[];
};

/* ---------------------------------------------------------------- IR */

export type BoolIR =
  | { op: "and"; args: BoolIR[] }
  | { op: "or"; args: BoolIR[] }
  | { op: "not"; arg: BoolIR }
  | { op: "term"; value: string }
  | { op: "phrase"; value: string };

export type SearchIR = {
  op: "HYBRID_SEARCH";
  filters: ResolvedFilter[];
  /** Lexical predicate, evaluated by PostgreSQL full-text search. */
  predicate: BoolIR;
  /** Text embedded for vector search (positive terms only). */
  semanticText: string;
  limit: number;
  fusion: { method: "rrf"; k: number };
};

export type Rewrite = { rule: string; description: string; before: string; after: string };

/* ---------------------------------------------------------------- codegen */

/** Exact argument object for the `hybrid_search_rrf` RPC (minus the runtime embedding). */
export type RpcArgs = {
  query_text: string;
  match_limit: number;
  match_offset: number;
  filter_kind: string | null;
  filter_language: string | null;
  filter_symbol: string | null;
  filter_type: string | null;
  rrf_k: number;
  search_mode: "hybrid" | "semantic" | "lexical";
};

export type CodegenOutput = {
  rpc: "hybrid_search_rrf";
  args: RpcArgs;
  /** Text to embed for `query_embedding`; null when there is no positive text. */
  embeddingText: string | null;
};

/* ---------------------------------------------------------------- driver */

export type StageStatus = "ok" | "failed" | "skipped";

export type StageResult = { stage: Stage; status: StageStatus; durationMs: number };

export type CompileOptions = {
  /** Filters chosen in the UI; checked by semantic analysis like any other constraint. */
  uiFilters?: { kind?: string | null; type?: string | null; language?: string | null };
  mode?: "hybrid" | "semantic" | "lexical";
  /** Result page size requested by the UI; a `limit N` in the query wins. */
  pageSize?: number;
  offset?: number;
  rrfK?: number;
};

export type Compilation = {
  source: string;
  ok: boolean;
  diagnostics: Diagnostic[];
  stages: StageResult[];
  tokens: Token[];
  ast: QueryNode | null;
  semantic: SemanticModel | null;
  ir: SearchIR | null;
  optimizedIr: SearchIR | null;
  rewrites: Rewrite[];
  output: CodegenOutput | null;
};
