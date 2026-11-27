# Intelligent Query Analyzer and Hybrid Search System

A Compiler Construction project: a compiler for a small search query language, placed in front of
a hybrid (keyword + semantic) search engine over documents and source code.

## Problem

Search boxes normally send raw text to a database. A sentence such as
*"Find Python functions that process CSV files"* then fails in two ways. Keyword search requires
every word, including *find*, *functions* and *that*, so it matches almost nothing. And the
structure the user expressed (Python, functions) is lost.

This project treats the query as a program. It is tokenised, parsed against a formal grammar,
checked for meaning, lowered to an intermediate representation, optimised, and compiled into one
parameterised database call. The result has the right filters and a clean keyword predicate. When a
query is wrong, the user gets a diagnostic that points at the offending characters.

## Objectives

1. Implement every classic compiler front-end and middle-end stage for a real query language.
2. Execute the compiled query against a real hybrid search engine (PostgreSQL full-text search +
   pgvector, fused with Reciprocal Rank Fusion).
3. Make every stage and every ranking decision inspectable in the UI.
4. Measure retrieval quality on a labelled benchmark instead of asserting it.

## Features

| Feature | What it shows |
|---|---|
| **Compiler Workbench** | Live output of each stage: the token table (line:col), the AST, the resolved constraints, the IR, the optimiser rewrites (before/after), and the exact RPC arguments. Diagnostics point at a caret in the source. |
| **Hybrid Search** | Compiled queries with server-side Kind/Type filters, pagination, and three modes (hybrid / semantic / keyword). Each result has a **Why this rank?** panel showing its keyword rank, vector rank, raw scores and the RRF arithmetic. |
| **Evaluation Lab** | Precision@5, MRR and Recall@5 for keyword, semantic and hybrid retrieval, plus ablations without the compiler. Results are shown per query. |
| **Document Library** | Browser-side extraction and chunking (PDF, DOCX, TXT, Python, Java, JS/TS) and MiniLM embeddings. Unchanged re-uploads are detected and skipped; changed files replace their earlier version. |
| **Search History / Usage Analytics** | Per-user history and aggregate usage from the database. |

## Demonstration path (≈10 minutes)

1. **Overview** – type a query; its compiled predicate and filters update as you type.
2. **Compiler Workbench** – choose *README example*:
   - **Lexer**: the token table, with line and column for each token.
   - **Parser**: the AST.
   - **Semantic**: the constraints and where each one came from.
3. Choose *Semantic error* (`find Python documents about indexing`). The S004 diagnostic marks
   `documents`, and the later stages are skipped. Then choose *Syntax error* and *Lexical error*.
4. Choose *Optimisation* and open the **Optimiser** tab. It shows idempotence, absorption and the
   filter eliminations, with the IR before and after.
5. Open the **Codegen** tab. It shows the arguments sent to `hybrid_search_rrf`. Click *Execute in
   Hybrid Search*.
6. **Hybrid Search** – open *Why this rank?* on a result, change the Kind/Type filters, and page
   through the results (this needs a configured Supabase project with indexed files).
7. **Evaluation Lab** – compare the strategies and open individual queries.

## Architecture

```text
Browser (Next.js 15, React 19)                         Supabase
┌──────────────────────────────────────────────┐       ┌───────────────────────────────────┐
│ query ─► lexer ─► parser ─► semantic ─► IR    │       │ PostgreSQL 15+                     │
│          ─► optimiser ─► codegen ────────────┼─RPC──►│  hybrid_search_rrf(args…)          │
│                              │ embeddingText │       │   ├─ full-text: fts @@ tsquery (GIN)│
│ MiniLM (Transformers.js) ◄───┘  → vector(384)│       │   ├─ vector: embedding <=> q (HNSW) │
│                                              │       │   └─ RRF: Σ 1/(k + rank)            │
│ extractor + chunker ─► embeddings ───────────┼──────►│  documents, document_chunks (RLS)  │
└──────────────────────────────────────────────┘       │ Auth (anonymous sessions), Storage │
                                                       └───────────────────────────────────┘
semantic_search/ (Python): the same compiler (conformance-tested) + local SQLite FTS5 / FAISS
engine and CLI, for offline experiments.
```

The compiler runs in the browser, so a query that does not compile never reaches the database.
The language, stages, diagnostics and optimiser rules are specified in
**[docs/GRAMMAR.md](docs/GRAMMAR.md)**.

### Two compilers, one language

The web app uses the TypeScript compiler (`frontend/src/lib/compiler`). The Python CLI
(`semantic_search/compiler`) implements the same grammar, diagnostics, IR and optimiser rules,
and generates SQLite FTS5 instead of the PostgreSQL RPC arguments.
`conformance/compiler-cases.json` holds 55 golden cases: valid and invalid queries, numbers,
accents, non-Latin text, mixed filters, boolean operators and every diagnostic. Both test suites
check every case against it.

## Technology

Next.js 15 · React 19 · TypeScript · Supabase (Auth, Storage, PostgreSQL 15+, pgvector, RLS) ·
Transformers.js (`Xenova/all-MiniLM-L6-v2`, 384-d) · mammoth (DOCX) · Python 3.10+ (CLI) ·
Vitest · Playwright + axe-core · PGlite (migration and evaluation tests).

## Database

Migrations live in `supabase/migrations` and are applied in filename order.

| Table | Purpose |
|---|---|
| `documents` | One row per uploaded file: owner, name, type, kind, status, `content_hash`. |
| `document_chunks` | Chunk text, a generated `fts` tsvector (GIN index), `embedding vector(384)` (HNSW), code symbol metadata. |
| `search_history` | Per-user query log. |

Row Level Security limits every table and the private `documents` Storage bucket to the owner
(`auth.uid()`). A chunk can only be attached to a document the caller owns. `hybrid_search_rrf`
and `get_usage_analytics` are `SECURITY INVOKER` (so RLS applies) and cannot be executed by `anon`.

## Setup

### Web app

```bash
cd frontend
npm ci
cp .env.example .env.local      # add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
npm run dev                     # http://localhost:3000
```

In the Supabase project:

1. Apply every file in `supabase/migrations` in order (`supabase db push`, or the SQL editor).
2. Enable **Anonymous Sign-Ins** (Authentication → Providers).
3. Configure rate limits for anonymous sign-ins (Authentication → Rate Limits). This is a
   dashboard setting; the code cannot enforce it.

Never put a service-role key in the browser.

Without Supabase configured, the Overview, the Compiler Workbench and the Evaluation Lab work
fully. Search, the library and history show an "unavailable" state.

### Python CLI

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt       # or: pip install -e .  (installs the `semantic-search` command)
python -m semantic_search explain "Find Python functions that process CSV files"
python -m semantic_search index ./my_documents --recursive
python -m semantic_search search "lang:python csv OR json -excel"
```

`explain` needs only the standard library. `index` and `search` need the packages in
`requirements.txt`. The first run downloads the sentence-transformers model.

## Testing

| Suite | Command | Covers |
|---|---|---|
| Frontend unit | `cd frontend && npm test` | compiler stages, optimiser soundness, conformance, ApiClient against a fake Supabase client, components |
| Lint / types / build | `npm run lint && npm run typecheck && npm run build` | |
| End-to-end | `npm run test:e2e` | 4 viewports; navigation, keyboard, focus trap, workbench, axe WCAG 2.1 A/AA in both themes. Uses installed Google Chrome; set `PW_CHANNEL=chromium` to use Playwright's Chromium. |
| SQL | `cd supabase/tests && npm ci && npm test` | replays all migrations on PGlite; RLS isolation, grants, RPC behaviour, filters, pagination, score columns |
| Python | `python -m unittest discover -s tests` | compiler (including conformance), processing, retrieval, CLI |

## Evaluation methodology

- **Corpus**: 48 files in `evaluation/corpus`. There are 33 topic files (code and notes) plus 15
  near-topic distractors, all written for this benchmark.
- **Queries**: 44 queries in `evaluation/queries.json`. 34 are natural-language and 10 are exact
  identifiers.
- **Relevance**: binary, at file level, written before any run (rules in the file). Version 1 of the
  corpus was saturated: semantic and hybrid both reached MRR 1.0. The distractors and identifier
  queries were added to make it discriminative. Existing labels were only extended where a new
  file met the same criterion.
- **Execution**: `npm --prefix frontend run evaluate`. It indexes the corpus with the app's
  extractor and chunker, embeds the chunks with the same MiniLM model, loads them into PostgreSQL
  (PGlite + pgvector, all migrations), and runs every query through `compile()` →
  `hybrid_search_rrf`.
- **Metrics**: chunk rankings are collapsed to file rankings (first occurrence wins).
  - P@5 = relevant files in the top 5, divided by 5.
  - Reciprocal rank = 1 / (rank of the first relevant file).
  - MRR = the mean of reciprocal rank over all queries.

Results of the committed run (2026-11-26, corpus `eb6bf5aa5064`):

| Strategy | P@5 | MRR | Recall@5 | Queries with no results |
|---|---|---|---|---|
| Keyword only | 0.136 | 0.614 | 0.591 | 17 |
| Semantic only | 0.227 | 0.948 | 0.947 | 0 |
| **Hybrid (RRF)** | **0.232** | **0.980** | **0.970** | 0 |
| Keyword, uncompiled query (ablation) | 0.123 | 0.545 | 0.523 | 20 |
| Hybrid, uncompiled query (ablation) | 0.232 | 0.980 | 0.970 | 0 |

The best achievable P@5 on these labels is 0.241, because most queries have one relevant file.

Reading the results:
- **Hybrid vs semantic**: per query, hybrid is better than semantic on 2 queries (`timingSafeEqual`,
  `heapq`) and worse on none. Exact identifiers are where keyword ranking helps.
- **Effect of the compiler on keyword search**: compiling raises keyword-only MRR from 0.545 to
  0.614.
- **Effect of the compiler on hybrid search**: none on this corpus, because the vector ranking
  already finds the files.
- **Size**: the benchmark is small and the labels were written by the corpus authors, so
  differences of one or two queries are indicative, not significant.

## Known limitations

- Not verified against a live Supabase project from this repository. Migrations, RLS and the RPC
  are tested on PGlite with stubbed `auth`/`storage` schemas. The Supabase dashboard settings above
  (anonymous sign-in rate limits) and a Content-Security-Policy still need checking on a real
  deployment.
- The `documents` bucket has a 20 MB size limit but no MIME-type allowlist, because browsers report
  inconsistent MIME types for source files.
- The query language has no parentheses (see [docs/GRAMMAR.md](docs/GRAMMAR.md) §8).
- The PDF extractor is a lightweight content-stream parser. It does not handle every PDF encoding
  (e.g. CID fonts without a ToUnicode map).
- Embeddings run on the browser's main thread. Indexing large files blocks the UI while it runs.
- The evaluation benchmark is small (44 queries, 48 files).

Earlier audit findings and their fixes are tracked in [AUDIT_REMEDIATION.md](AUDIT_REMEDIATION.md).

## Team

- Amar Jaleel
- Azhar Ali
- Faizan
- Kamran Khan
