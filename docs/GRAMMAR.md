# Query language specification

This document specifies the search query language implemented by
`frontend/src/lib/compiler/` (used by the web app) and `semantic_search/compiler/`
(the local Python CLI). Both implementations must produce identical results for every case in
`conformance/compiler-cases.json`; the check runs in both test suites.

## 1. Pipeline

| Stage | Input → output | File (TypeScript) |
|---|---|---|
| Lexical analysis | source text → tokens with span, line, column | `lexer.ts` |
| Syntax analysis | tokens → `QueryNode` AST (recursive descent) | `parser.ts` |
| Semantic analysis | AST → validated `SemanticModel` (typed constraints) | `semantic.ts` |
| IR generation | model → `SearchIR` (boolean predicate + filters) | `ir.ts` |
| Optimisation | `SearchIR` → simplified `SearchIR` + rewrite log | `optimizer.ts` |
| Code generation | `SearchIR` → arguments of `hybrid_search_rrf` | `codegen.ts` |

Every stage collects diagnostics instead of throwing. The driver (`index.ts`) stops after the first
stage that reports an error, and the remaining stages are marked *skipped*.

## 2. Grammar (ISO 14977 EBNF)

```ebnf
query        = [ ACTION ] , { prefix_item } , { body_item } , EOF ;

prefix_item  = TARGET | LANGUAGE | filter | limit | AND ;
body_item    = RELATION | AND | filter | limit | disjunction ;
               (* the prefix ends at the first RELATION or search term *)

disjunction  = unary , { OR , unary } ;        (* OR binds tighter than juxtaposition *)
unary        = { NOT | MINUS } , primary ;
primary      = PHRASE | term ;
term         = WORD | NUMBER | ACTION | TARGET | LANGUAGE | RELATION | LIMIT ;
               (* inside the body, keywords are ordinary terms *)

filter       = FIELD , ":" , ( term | PHRASE ) ;
limit        = LIMIT , NUMBER ;

(* ---- lexical grammar ---- *)
ACTION    = "find" | "show" | "search" | "locate" | "get" | "list" | "fetch" ;
TARGET    = "function(s)" | "method(s)" | "class(es)" | "code" | "file(s)"
          | "document(s)" | "doc(s)" | "note(s)" | "paper(s)" ;
LANGUAGE  = "python" | "py" | "javascript" | "js" | "java" | "typescript" | "ts" ;
RELATION  = "that" | "which" | "where" | "with" | "about" | "for" | "on" | "in"
          | "related" | "to" | "regarding" | "containing" ;
LIMIT     = "limit" | "top" | "first" ;
FIELD     = word immediately followed by ":" ;     (* lang kind type ext symbol *)
OR        = "or" | "OR" ;   AND = "and" | "AND" ;   NOT = "NOT" (upper case only) ;
MINUS     = "-" immediately followed by a term or phrase ;
PHRASE    = '"' , { any character except '"' and line breaks } , '"' ;
NUMBER    = digit , { digit } ;
WORD      = (letter | digit | "_" | "#" | "+") , { letter | mark | digit | "_" | "#" | "+" | "." | "'" | "-" } ;
            (* Unicode letters/marks: naïve, 日本語; trailing . ' - are not part of a word *)
```

### Precedence and associativity

| Construct | Meaning | Binding |
|---|---|---|
| `NOT x`, `-x` | negation | tightest |
| `x OR y` | disjunction | tighter than juxtaposition |
| `x y` (or `x AND y`) | conjunction | loosest |

So `parse csv OR json -excel` means `parse ∧ (csv ∨ json) ∧ ¬excel`.
Parentheses are **not** part of the language (diagnostic P004); the precedence above makes them
unnecessary for the conjunctive form that PostgreSQL `websearch_to_tsquery` can execute.

### Contextual keywords

Keywords (`find`, `functions`, `python`, `limit`, …) are structural only in the *prefix*: before the
first relation word (`that`, `about`, …) or the first search term. Afterwards they are ordinary
terms. `Find Python functions that get user profiles` therefore searches for *get user profiles*
in Python functions; `find code about rate limit handling` keeps *limit* as a term because it is not
followed by a number.

## 3. Semantic rules

| Code | Rule |
|---|---|
| S001 | Filter fields: `lang`/`language`, `kind`, `type`/`ext`, `symbol`. |
| S002 | Values must be in the field domain: kind ∈ {code, document}; language ∈ {python, javascript, java, typescript}; symbol ∈ {function, class}; type ∈ {pdf, docx, txt, py, js, jsx, ts, tsx, java}. Aliases (`py`, `methods`, `.py`) are normalised. |
| S004 | Constraints on one field must agree. Language, symbol and code file types imply kind = code; pdf/docx/txt imply kind = document; a type implies its language. Filters chosen in the search panel are checked the same way. |
| S007 | `limit N` may appear once. |
| S008 | 1 ≤ N ≤ 100. |
| S009 | At least one search term. |
| S010 | Not only negated terms. |
| S011 | A negated term cannot be an operand of OR. |
| S012 | Warning: `files` alone does not restrict the search. |

Keyword qualifiers become constraints with origin *keyword*, `field:value` filters have origin
*field*, panel filters have origin *ui*. If a search returns nothing, the application retries once
without *keyword* constraints and tells the user which constraints were relaxed; *field* and *ui*
constraints are never relaxed.

## 4. Diagnostics

Every diagnostic has a code, severity, stage, message, source span, 1-based line and column, and
usually a hint. Lexical: L001 control character, L002 unterminated phrase, L003 empty phrase,
L004 unexpected character (warning). Syntax: P001 OR operand missing, P002 NOT/- without operand,
P003 filter without value or stray :, P004 parentheses, P005 AND operand missing. Optimiser:
O001 (warning) the predicate requires and excludes the same term.

## 5. Intermediate representation

```text
SearchIR  = { op: HYBRID_SEARCH, filters: [ (field, value, origin, span) ],
              predicate: BoolIR, semanticText, limit, fusion: { rrf, k } }
BoolIR    = and(BoolIR*) | or(BoolIR*) | not(BoolIR) | term(text) | phrase(text)
```

The body lowers to `and(clause₁ … clauseₙ)`. `semanticText` is the concatenation of positive
terms (negated terms are not embedded).

## 6. Optimisation passes

All passes preserve the set of matching chunks (full-text matching is a case-insensitive boolean
formula over lexemes); this is checked exhaustively in `tests/unit/workbench-evaluation.test.tsx`.

| Rule | Rewrite |
|---|---|
| case-folding | lower-case terms (enables the passes below) |
| double-negation | ¬¬x ⇒ x |
| flatten | nested ∧/∨ of the same operator merged; single-operand ∨ unwrapped |
| idempotence | x ∧ x ⇒ x, x ∨ x ⇒ x |
| absorption | x ∧ (x ∨ y) ⇒ x |
| duplicate-filter-elimination | identical constraints merged |
| implied-filter-elimination | kind dropped when implied by symbol/language/type |

## 7. Code generation

The optimised IR becomes the argument object of `public.hybrid_search_rrf`
(`supabase/migrations/20261126_search_v2.sql`):

| IR | RPC argument |
|---|---|
| predicate | `query_text` in `websearch_to_tsquery` syntax: juxtaposition = AND, `or`, `-x`, `"phrase"` |
| filters | `filter_kind`, `filter_language`, `filter_symbol`, `filter_type` |
| limit, page | `match_limit`, `match_offset` |
| fusion.k | `rrf_k` |
| semanticText | embedded in the browser → `query_embedding` |

Values travel as bound parameters; no SQL text is generated. The Python compiler additionally
generates an SQLite FTS5 `MATCH` expression (`a AND (b OR c) NOT d`) for the local engine.

## 8. Limitations

- No parenthesised grouping, so a disjunction of conjunctions (`(a b) OR c`) cannot be expressed.
- `NOT` must be upper case; lower-case `not` is an ordinary word, so natural sentences keep it.
- PostgreSQL stems English words (`processing` matches `process`), and drops stop words; the
  compiler does not model stemming.
- The keyword vocabulary is fixed and English-only; other languages are searched as plain terms.
- Columns are UTF-16 code units in TypeScript and code points in Python; they differ only for
  characters outside the Basic Multilingual Plane (e.g. emoji). The conformance cases stay inside it.
