# Audit Remediation Tracker

**Source audit:** `docs/audit/codebase_audit_intelligent_query_analyzer_hybrid_search_system.html`
(copied byte-for-byte from the provided file, SHA-256
`da38b609c9856e2f5cbe180bd7a5b558e13065e1aeba7d100f923d2008a0546c`; left unchanged).
**Branch:** `audit-remediation` (from `main` @ `33dc4b4`). Nothing committed or pushed.
**Not used as the audit:** the repository's own `PROJECT_AUDIT.md`, `BUG_REPORT.md`, `THEME_AUDIT.md` (upstream self-reports).

## How evidence was gathered

| Area | Method |
|---|---|
| Baseline | Pristine `git worktree` of `main` (`33dc4b4`), same `node_modules` / Python venv. Every new regression test was also run against this worktree to show it fails before the fix. |
| SQL / RLS | No PostgreSQL or Docker on the machine. Migrations are replayed on **PGlite 0.2.17** (PostgreSQL 16 + pgvector) with a minimal stub of Supabase roles, `auth.uid()`, `storage.*` and default grants: `supabase/tests/` (`npm ci && npm test`). Run twice: `vector` in `public`, and pre-installed in `extensions` (hosted Supabase default). This is a stub, **not** a Supabase replica. |
| Frontend | Vitest + Testing Library with an in-memory fake of the Supabase JS client (`frontend/tests/unit/api-client.test.ts`). |
| Python | `unittest` with system Python 3.12 (no optional deps) and a venv with `pymupdf`, `python-docx`, `tree-sitter*`, `faiss-cpu`, `numpy`, `torch` (CPU). `sentence-transformers` could not be installed (network kept dropping); tests do not import it. |

## Baseline (pristine `main`, before any change)

| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | pass (0 problems) |
| Types | `npm run typecheck` | pass |
| Unit | `npx vitest run` | 54/54 pass |
| Build | `npm run build` | pass |
| E2E | `npm run test:e2e` | not run at baseline (no Playwright browsers installed) |
| Python, system 3.12 (no optional deps) | `python3 -m unittest discover -s tests` | 9 pass, 3 suites **import errors** (`pymupdf`, `numpy` missing) |
| Python, venv with deps | same | 28/28 pass |
| CLI without native deps | `python3 -m semantic_search --help` | **crash** `ModuleNotFoundError: No module named 'tree_sitter_java'` |
| Migrations replay | `node migrations.test.mjs <baseline>/supabase/migrations` | **fails**: `20261123_supabase_native_runtime.sql: syntax error at or near "$"` |

---

## A. Findings from the provided audit report

Status legend: **Fixed** (reproduced, fixed, regression-tested) · **Fixed (code evidence)** · **Partially fixed** · **Not reproducible** · **Deferred** · **Blocked**.

### SQL / database

| ID | Finding | Sev | Location | Verification | Root cause | Fix | Regression test | Status |
|---|---|---|---|---|---|---|---|---|
| DB-01 | Invalid `do $ … end $;` blocks | P0 | `20261123_supabase_native_runtime.sql` | Replay: `syntax error at or near "$"` | Dollar quoting needs `$$`/`$tag$`; single `$` is not a delimiter | Replaced the 8 delimiters with `$$` | `supabase/tests` "all migrations apply" | Fixed |
| DB-02 | `extensions.vector` type does not exist when `vector` lives in `public` | P0 | same, lines 160/219 | Replay after DB-01: `type extensions.vector does not exist` | Schema-qualified type, but `20261121` may have installed `vector` in `public` | Unqualified `vector(384)`; resolved through the function's `search_path = public, extensions`. Replays both layouts | same, both variants | Fixed |
| DB-03 | Two `hybrid_search_rrf` overloads (7 and 8 params) | P0 | `20261121` vs `20261123` | Replay: `pg_proc` lists both signatures | `create or replace` with a new parameter list creates an overload | New migration `20261125_audit_remediation.sql` drops the 7-param overload | "DB-03 single overload" | Fixed |
| DB-04 | RPC recomputes `to_tsvector()` and bypasses GIN index | P1 | `20261123` RPC | `EXPLAIN` on 5 000 rows: `fts @@ …` uses `Bitmap Index Scan on idx_chunks_fts`; `to_tsvector('english', chunk_text) @@ …` is a `Seq Scan` | Predicate did not match any index expression | RPC matches on `c.fts`. Migration ensures the generated `fts` column + GIN index exist, drops the redundant expression index | "DB-04 RPC matches on indexed c.fts" | Fixed |
| DB-05 | `rrf_k=-1` divides by zero; `match_limit NULL` | P2 | RPC | Replay: `rrf_k=-1` → `division by zero`; `rrf_k NULL` → every score 0. `match_limit NULL` was **already** bounded by `greatest(1, least(…))` | No parameter normalisation | `params` CTE: `greatest(1, coalesce(rrf_k,60))`, `coalesce(match_limit,10)` clamped 1–100, normalised `search_mode`; deterministic tie-break | 3 DB-05 checks | Fixed (NULL-limit part already OK) |

### Frontend logic / API

| ID | Finding | Sev | Location | Verification | Root cause | Fix | Regression test | Status |
|---|---|---|---|---|---|---|---|---|
| API-01 | `pako` undeclared, `require("pako")` | P1 | `client-extractors.ts`, `package.json` | `pako@1.0.11` is hoisted only as a transitive dep of `mammoth → jszip`. Built bundle **does** contain pako (webpack module 79 in a lazy chunk), so the claim "silently evaluates to null" did **not** reproduce on this lockfile; the undeclared dependency is real and breaks if `mammoth` changes | Relies on hoisting of a transitive dep | Declared `"pako": "^1.0.11"` (same resolved version; lockfile root entry only) | Existing FlateDecode tests + build check | Fixed (dependency declared); runtime null claim Not reproducible |
| API-02 | Compiler `content_kind` filter ignored | P1 | `api-client.ts` search | Unit test on baseline: `filter_kind` is `null` for "find notes about indexing" | Only `options.kind` was passed to the RPC | Explicit UI kind wins, else compiler kind; fallback drops compiler-derived kind but keeps an explicit one | `api-client.test.ts` API-02 (3) | Fixed |
| API-03 | History insert failure discards results | P1 | `api-client.ts` | Unit test: baseline rejects with "history could not be saved" | `throw` after a successful RPC | Insert wrapped; failure logged with `console.warn` | API-03 (2) | Fixed |
| API-04 | Status hard-coded "Indexed" | P1 | `listFiles` | Unit test | Literal `"Indexed"` | `mapDocumentStatus()` maps `indexed/processing/uploaded/failed` | API-04 (2) | Fixed |
| API-05 | Upload bypasses validation; raw `file.name` in storage key; `.ts/.tsx` not allowed | P1 | `uploadFiles`, `upload-validation.ts` | Unit tests on baseline: `.exe` reaches Storage; key `user-1/<ts>_../x/My File.txt` | No validation in the client method; no key sanitisation; allowlist out of sync with extractor | `validateUploads()` inside `uploadFiles`; `buildStoragePath()` (basename, `[A-Za-z0-9._-]`, ≤120 chars, never escapes `<uid>/`); `.ts/.tsx` allowed; `upsert:false` | API-05 (4) | Fixed |
| API-06 | Failed model load cached forever; empty text → zero vector | P2 | `web-embedder.ts` | Unit tests (mocked `@xenova/transformers`) fail on baseline | Rejected promise never cleared; zero vector has undefined cosine | `.catch` resets `extractorPromise`; blank text → `null` (stored as NULL embedding, skipped by vector search) | `audit-lib.test.ts` API-06 (2) | Fixed |
| API-07 | Any `const/let/public/private` tagged as function; file-wide identifier cap 50 | P2 | `chunker.ts` | Unit tests: `const MAX_SIZE = 5` → `function`; later chunks of a 600-line file had no identifiers | Over-broad regex; `allIds` computed once per file | Definition-shaped patterns (`def x(`, `function x(`, arrow/function expressions, Java/C# methods), word-bounded `class`; identifiers per chunk | API-07 (4) | Fixed |
| API-08 | PDF `\(([^)]*)\)` truncates strings; Stage 7 fabricates 14.8 ms and cites SQLite/FAISS | P2 | `client-extractors.ts`, `compiler-engine.ts` | Unit tests: `(f(x) = (a+b))` truncated; stage 7 `durationMs 14.8` | Non-balanced regex; stale hard-coded metadata | `scanPdfStrings()` (balanced parens, `\(` `\)` `\\` `\n` octal, line continuations, hex, ordered TJ arrays); Stage 7 `status:"ready"`, `durationMs:0`, PostgreSQL FTS + pgvector; pipeline view shows "on search"; stale SQLite/FAISS copy in search/settings/overview updated | API-08 (5) | Fixed |

### Frontend UI / UX

| ID | Finding | Sev | Location | Verification | Root cause | Fix | Regression test | Status |
|---|---|---|---|---|---|---|---|---|
| FE-01 | Settings not saved in System theme | P1 | `search-workspace.tsx` | Component test on baseline: saved `resultsPerPage` lost | Theme effect returned early before `localStorage.setItem` | Split into a theme effect and a persistence effect | `audit-components.test.tsx` FE-01 | Fixed |
| FE-02 | Library preview always "[No preview available]" | P1 | `preview-modal.tsx`, `api-client.ts` | Code + test: `contentPreview` never populated | No data source for library previews | `ApiClient.getFilePreview()` (first 3 chunks by `chunk_index`, RLS-scoped); modal loads on demand with loading/error states and ignores stale responses | FE-02 (3 component, 2 API) | Fixed |
| FE-03 | Voice handlers survive unmount; stale `searchMode` | P1 | `search-view.tsx` | Component tests with a fake `SpeechRecognition` | Cleanup only called `stop()`; closure captured mode | Null `onresult/onerror/onend` on unmount; mode read via ref | FE-03 (2) | Fixed |
| FE-04 | Delete auto-cancel fires mid-delete; drop ignores upload lock | P2 | `library-view.tsx` | Component tests (fake timers / two drops) | Timer ignored `deletingId`; `handleDrop` lacked guard | Timer skipped while that id is deleting; `if (uploading) return` | FE-04 (2) | Fixed |
| FE-05 | Stale data / out-of-order refreshes; header toggle no-op in system mode on dark OS | P2 | `search-workspace.tsx`, `header.tsx` | Component test: toggle in system/dark did nothing | Toggle compared `settings.theme === "dark"`; no refresh sequencing; failed slices kept old values | `resolvedTheme` passed to header and used by toggle; `refreshSeq` guard; failed slices set to `null` | FE-05 toggle test (sequencing covered by code review only) | Fixed |
| FE-06 | Palette: no Overview, no filter, no arrows | P2 | `command-palette.tsx` | Code | — | Overview entry; page links filtered by text; combobox/listbox with ArrowUp/Down + Enter, `aria-activedescendant`; Enter with text still runs the direct search | FE-06 (5) | Fixed |
| FE-07 | Kind/type filters client-side only; history "Top Match: Matched" and fixed `badge-hybrid`; copy-timer race; analyzer link uses live input | P2 | `search-view.tsx`, `history-view.tsx` | Component tests | — | History shows a top match only when recorded and hits > 0; `badge-${mode}`; single copy timer via ref (also in preview modal); analyzer link uses `trace.sourceQuery`. **UI kind/type filters still post-filter the returned top-N** (compiler kind now reaches the RPC, API-02) | FE-07 (3) | Partially fixed (UI filters → RPC deferred: would re-run the search on every filter click; product decision) |
| FE-08 | `display:flex` on `<td>`; info notice uses red error banner; duplicate tag keys | P3 | `overview-view.tsx`, `trace-source-notice.tsx`, `api-client.ts` | Tests | — | Inner flex `<div>`; `.backend-banner.info-banner` variant; tags de-duplicated | FE-08 (3) | Fixed |

### Python CLI / backend

| ID | Finding | Sev | Location | Verification | Root cause | Fix | Regression test | Status |
|---|---|---|---|---|---|---|---|---|
| PY-01 | Eager native imports crash `--help`/`explain` | P1 | `cli.py`, `processing/*`, `retrieval/*` | Reproduced with system Python | Top-level imports of tree-sitter/PyMuPDF/FAISS through package `__init__`s | Lazy package exports (`__getattr__`), CLI imports processing/retrieval inside `index`/`search`, grammars and `pymupdf` imported on first use with a `ProcessingError` if missing | `tests/test_cli.py` (runs CLI with native modules blocked) | Fixed |
| PY-02 | `get/list/limit/function` in topic → `ParseError` | P1 | `parser.py` | Reproduced (`Unexpected second action 'get'`) | Keywords treated structurally anywhere | Keywords are structural only before the first relation word; `limit` is a directive only when followed by a number | `test_compiler.py` KeywordsInTopic (6) | Fixed |
| PY-03 | Chunk-id collisions across DOCX sections | P1 | `chunking.py` | Reproduced: 5 chunks → 4 unique ids (repeated section heading / second windows of equal sections) | Ordinal restarted per section group; section not in id | Document-wide ordinal + section in `_chunk_id` | `test_audit_regressions.py` ChunkId | Fixed (ids change once; `index` re-writes per file) |
| PY-04 | Quoted phrases split into `"a" OR "b"` | P1 | `parser.py`, `local_index.py` | Reproduced: FTS query `"neural" OR "networks"` | Parser dropped quotes | Parser keeps `"…"` in the lexical topic; semantic query strips quotes; `build_fts_query` already preserves quoted phrases | compiler PhraseRegression (2) + FTS phrase match test | Fixed |
| PY-05 | Corrupt DOCX → `BadZipFile`/`KeyError`; merged cells repeated | P2 | `documents.py` | Reproduced both | Only `PackageNotFoundError` caught; `row.cells` repeats spanned cells | Catch `BadZipFile, KeyError, ValueError` → `ProcessingError`; de-duplicate by `cell._tc` | DocxRobustness (3) | Fixed |
| PY-06 | NUL in phrases bypasses check; multi-line quotes; `search` creates missing DB | P2 | `lexer.py`, `cli.py` | Reproduced all three | Per-token control check; parity-only quote check; SQLite creates files | Whole-input control-char validation; a lone `"` token raises; `search` returns an empty result + warning without opening a missing DB | compiler LexerValidation (4), `test_cli.py` | Fixed |
| PY-07 | No `[build-system]`/script; double compile; duplicate `limit` overwrites | P3 | `pyproject.toml`, `cli.py`, `parser.py` | Reproduced | — | setuptools build-system, `semantic-search` script, package discovery; compile result reused; second numeric `limit` → `ParseError` | `test_cli.py`, compiler test | Fixed |

### Audit "potential issues", security and performance sections

| Ref | Item | Verification | Action | Status |
|---|---|---|---|---|
| SEC-1 | Anonymous sessions: no CAPTCHA / rate limit / quotas | Code: `signInAnonymously()` on demand | Needs Supabase Auth settings (rate limits, CAPTCHA) and quota policy | **Blocked** (dashboard/infrastructure) |
| SEC-2 | No server-side upload enforcement | Replay: `file_size_limit` NULL | Bucket `file_size_limit = 20 MB`. `allowed_mime_types` **not** set: browsers report inconsistent MIME types for `.py/.java/.ts` (often empty), so an allowlist could block valid uploads without live testing | Partially fixed |
| SEC-3 | Chunk insert without parent-document ownership | Replay: user A inserted a chunk on user B's document | `iqa_chunks_insert_own` adds `EXISTS (documents d … d.user_id = auth.uid())` | Fixed |
| SEC-4 | RPC executable by PUBLIC/anon | Replay: `has_function_privilege('anon', …) = true` | `revoke all … from public, anon` | Fixed |
| SEC-5 | No HTTP security headers | `curl -I` | `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` (verified on `next start`). **CSP not added**: Transformers.js loads model/WASM from CDNs; needs live verification | Partially fixed |
| SEC-6 | Unsanitised storage keys | = API-05 | — | Fixed |
| SEC-7 | ZIP bomb / symlink DoS; unpinned HF model revisions | Not reproduced | — | Deferred |
| SEC-8 | `TEST_REPORT.md` leaks a local Windows path | Confirmed | Path replaced with `<repo>` | Fixed |
| POT-1 | Dialog focus trap escapes from container | Reproduced (Shift+Tab from `tabIndex=-1` container not prevented) | Wrap when focus is on the container/outside the items | Fixed (`audit-lib.test.ts`) |
| POT-2 | Storage deleted before DB row | Unit test on baseline | DB row first (chunks cascade), Storage second; cleanup failure reported as `storage_cleanup_failed` | Fixed |
| POT-3 | `style.name` None; tree-sitter empty `node.text`; FAISS `limit <= 0` | Probes on baseline: no crash (`limit 0` → `[]`; broken JS parsed); lexical `limit<1` unreachable through the engine | Speculative guards reverted | Not reproducible |
| PERF-1 | Full-table FTS | = DB-04 | — | Fixed |
| PERF-2 | Non-sargable `lower(column)` | Code | RPC compares `c.language = lower($input)` (stored values are lower-case) | Fixed |
| PERF-3 | Duplicate RLS policies and indexes | Replay | Dropped the 13 legacy `"Users can …"` policies and 3 covered indexes; 14 `iqa_*` owner policies verified present | Fixed |
| PERF-4 | `getAnalytics()` downloads all rows | Code | `get_usage_analytics()` SQL aggregate (SECURITY INVOKER, RLS-scoped, anon revoked); client falls back to the old path if the RPC is not deployed | Fixed (replay + unit tests) |
| PERF-5 | 4–6 Supabase queries on every view switch | Code | Refresh on mount and only for data views (overview/library/history/analytics) | Fixed (code review; no dedicated test) |
| PERF-6 | Chunk inserts in one payload | Code | Batches of 100 rows; failure rolls back the document | Fixed (2 tests) |
| PERF-7 | FAISS rebuilt after every file during `index` | Code | `LocalSearchIndex.bulk()` defers to one rebuild; CLI uses it | Fixed (test) |
| PERF-8 | Main-thread ONNX; keystroke re-render cascade; Google Fonts `@import`; full-corpus FAISS sort; FTS5 deletes; quadratic line counting | — | Architectural or tuning work without a correctness defect | Deferred |
| PERF-9 | `mammoth` statically imported | Build output: the extractor module (incl. mammoth) is in a lazily loaded chunk (`Promise.all([e(499),e(119)])`) | — | Not reproducible |
| CLEAN | `_probe.mjs`, `demo.py`, `onnxruntime-web`, root reports, dead CSS/exports, unused columns | — | Cleanup, not defects; deleting them was out of scope. `20261123_remove_duplicate_embedding_index.sql` renamed instead (see NEW-01) | Deferred |
| ARCH | God components, no URL routing, diverged compilers | — | Architectural redesign out of scope; compiler divergence reduced (NEW-06) | Deferred |

---

## B. Additional bugs found independently

| ID | Finding | Sev | Location | Verification | Root cause | Fix | Regression test | Status |
|---|---|---|---|---|---|---|---|---|
| NEW-01 | Two migrations share version `20261123` | High | `supabase/migrations` | File names: Supabase CLI keys `schema_migrations` on the numeric prefix | Same timestamp prefix on two files | Renamed `…remove_duplicate_embedding_index.sql` to `20261124_…` (idempotent `drop index if exists`; on an existing project it will simply be applied as a new version) | migration replay lists 4 distinct versions | Fixed (code evidence; not run against the Supabase CLI) |
| NEW-02 | `20261121` RPC fails when `vector` is in `extensions` | High | `20261121_hybrid_search.sql` | Replay: `operator does not exist: extensions.vector <=> extensions.vector` | `SET search_path = public` hides the operator | `public, extensions` | replay variant 2 | Fixed |
| NEW-03 | README flagship query "Find Python functions that process CSV files" loses its function filter | High | `compiler-engine.ts` parser | Probe: `target:"file"`, `topic:"process CSV"`, filters only `language` | Every later target word overwrote the first | First target kept; later target words stay topic words | `audit-lib.test.ts` NEW-03 | Fixed |
| NEW-04 | Numbers dropped from topic; `2fa` split | Medium | TS tokenizer/parser | Probe: "error 404 handler" → "error handler" | NUMBER tokens never added; `\d+` matched before words | Numbers kept; a NUMBER is a token of only digits | NEW-04 | Fixed |
| NEW-05 | Non-ASCII words split/dropped (`naïve` → `na ve`, CJK lost) | Medium | TS tokenizer | Probe | ASCII-only character class | Unicode `\p{L}\p{M}\p{N}` with `u` flag | NEW-05 | Fixed |
| NEW-06 | TS compiler drops keywords inside the topic ("rate limit handling" → "rate") | Medium | TS parser | Probe | Same class of bug as PY-02 | Same rule as the Python fix (keywords structural only in the prefix) | NEW-06 | Fixed |
| NEW-07 | Every prose chunk stored with `page_number = 1` → all TXT/DOCX/PDF results say "Page 1" | Medium | `chunker.ts` | Code: extractor never passes a page, default `1`; `api-client` renders `Page ${page_number}` | Default argument | Default `undefined` (UI shows "Section") | NEW-07 | Fixed |
| NEW-08 | Whitespace-only code file indexed as a filename-only chunk | Low | `chunker.ts` | Unit test | `split()` always yields ≥1 line | Return `[]` for blank source (upload then reports "no searchable text") | NEW-08 | Fixed |
| NEW-09 | Zero-result fallback sends the raw sentence as `query_text` | Medium | `api-client.ts` | Unit test on baseline: `query_text` = "Find Python functions that process CSV files" | `websearch_to_tsquery` ANDs every word, so the lexical side rarely matches in the fallback | Fallback reuses the compiled lexical query | "compiler-filter fallback" (3) | Fixed |

---

## Final verification (this branch)

| Check | Command | Result |
|---|---|---|
| Lint | `cd frontend && npm run lint` | pass (0 problems) |
| Types | `npm run typecheck` | pass |
| Unit | `npx vitest run` | **116/116** pass (54 existing + 62 new) |
| Build | `npm run build` | pass |
| Headers | `next start` + `curl -I` | 4 headers present |
| E2E | `npm run test:e2e` | see final report |
| SQL | `cd supabase/tests && npm ci && npm test` | all checks pass, both `vector` schema layouts |
| Python, venv with deps | `python -m unittest discover -s tests` | **55/55** pass (28 existing + 27 new) |
| Python, system 3.12 without optional deps | same | compiler + CLI suites pass; 4 suites need optional deps (import errors, as at baseline) |
| New tests against baseline | copied into the pristine worktree | frontend 42/47 fail; Python compiler 9/22 fail, `test_cli` cannot import; regression suite 7/8 fail; SQL replay aborts on DB-01 |

## Remaining / unverified

- Not tested against a real Supabase project (no credentials; no production changes were made). RLS, grants and RPCs were verified on PGlite with stubs.
- SEC-1 (anonymous-auth abuse) needs Supabase dashboard settings. SEC-2 MIME allowlist and SEC-5 CSP need live verification.
- FE-07 UI kind/type filters still filter the returned top-N in the browser.
- Deferred performance/architecture/cleanup items listed above.

---

# Phase 2: compiler, search, evaluation and UI rework

Scope: turn the remediated code base into a defensible Compiler Construction project (see the
README). Everything below is in the working tree on `audit-remediation`; nothing was committed.

## Decisions and their evidence

| Area | Before | Change | Evidence |
|---|---|---|---|
| Compiler (TS) | Keyword matcher (`compiler-engine.ts`), no grammar or diagnostics; stage 7 metadata hard-coded | New compiler in `frontend/src/lib/compiler/`: scanner with spans/line/col → recursive-descent parser for an EBNF grammar → semantic analysis; 19 diagnostic codes across lexer (4), parser (5), semantic analysis (9) and optimiser (1) → boolean IR → 7 optimisation rules with rewrite log → code generation of `hybrid_search_rrf` arguments. Old engine and the analyzer/pipeline views removed. | `docs/GRAMMAR.md`; unit tests; optimiser soundness test (exhaustive truth-table check) |
| Compiler (Python) | Different keyword sets, AST and behaviour | Re-implemented with the same grammar, codes, IR and rules; generates SQLite FTS5 for the local engine, which now executes the compiled expression | `conformance/compiler-cases.json` (55 cases) checked by both `tests/test_compiler_conformance.py` and `frontend/tests/unit/compiler-conformance.test.ts` |
| FE-07 (Kind/Type filters client-side) | Filters hid already-returned rows | Filters are compiled as constraints (conflicts with the query → S004) and sent to the RPC; new `filter_type`, `match_offset` and `candidate_count`; offset pagination | SQL tests V2 (PGlite); `components.test.tsx` “re-runs the search…”, “pages through…” |
| Ranking explainability | Only RRF score and ranks | RPC returns `ts_rank_cd` score and cosine similarity; UI shows contributions 1/(k+r), their sum, and the margin over the next result | SQL test “V2 exposes lexical score and cosine similarity”; `workbench-evaluation.test.tsx` |
| Zero-hit fallback | Retried without compiler filters | Only keyword-inferred constraints are relaxed; explicit and UI constraints are never relaxed; the UI says what was relaxed. Bug found: relaxation dropped a UI `kind` the optimiser had folded into `symbol` → fixed by re-deriving filters from the semantic model | `api-client.test.ts` fallback tests |
| Evaluation | P@1/P@5/MRR hard-coded to 0 | `frontend/scripts/evaluate.ts` runs the real pipeline over a labelled benchmark (48 files, 44 queries) on PGlite + pgvector with MiniLM; results in `frontend/src/data/evaluation-results.json`; Evaluation Lab renders them | Test recomputes MRR/P@5 from the per-query rankings |
| Index management | Re-upload created duplicates | SHA-256 `content_hash`: identical re-upload skipped, changed file replaces the old version after the new one is indexed | `api-client.test.ts` duplicate tests |
| Design | Indigo/teal SaaS dashboard, gradients, glass blur | Token-based system: neutral greys + one red accent, IBM Plex, tight radii, no gradients/blur; light default, dark available | axe WCAG 2.1 A/AA scans in both themes (E2E) |

## Evaluation result (2026-11-26 run)

Hybrid MRR 0.980, semantic 0.948, keyword 0.614. Hybrid beats semantic on 2 of 44 queries and
loses on none. Compiling improves keyword-only MRR from 0.545 to 0.614, and has no effect on
hybrid MRR on this corpus. Version 1 of the corpus (33 files, 34 queries) was saturated: semantic
and hybrid both scored MRR 1.000. Distractor files and identifier queries were therefore added
before the reported run; no existing label was changed except one documented extension.

## Verification (this phase)

| Check | Result |
|---|---|
| `npm run lint`, `npm run typecheck` | pass |
| `npx vitest run` | 187 passed (8 files) |
| `npm run build` | pass |
| Playwright (Chromium via `PW_CHANNEL=chromium`; system libs extracted locally because the WSL distro lacks `libnss3`/`libasound2`) | all 4 viewports (desktop-1920, laptop-1366, tablet-820, mobile-390): 122 passed, 2 skipped (sidebar-collapse test is skipped where the sidebar is a drawer) |
| `supabase/tests` (PGlite) | all checks pass, both `vector` schema layouts |
| Python with deps | 63 passed |
| Bug found by the 4-viewport run | axe `label-content-name-mismatch` on `.header-search-bar` (aria-label differed from visible text). Fixed: name now comes from the visible label (visually hidden, not `display:none`, on mobile) plus `aria-keyshortcuts="Control+K"` |

## Still not verified

- A live Supabase project (no credentials). In particular, `20261126_search_v2.sql` must be applied
  before the new client is deployed: the client calls the 10-argument RPC.
- Anonymous sign-in rate limits (dashboard setting) and a Content-Security-Policy.
