// SQL regression checks for the audit findings (AUDIT_REMEDIATION.md).
// Replays supabase/migrations/*.sql on PGlite (PostgreSQL + pgvector) with a minimal stub of
// Supabase's auth/storage schemas, once with `vector` in public and once in `extensions`.
// Usage (from supabase/tests): npm ci && npm test
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setup, asUser } from "./harness.mjs";

const dir = process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const variants = [false, true];
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
  if (!ok) failures++;
};

const A = "00000000-0000-0000-0000-00000000000a";
const B = "00000000-0000-0000-0000-00000000000b";
const vec = (i) => "[" + Array.from({ length: 384 }, (_, j) => (j === i ? 1 : 0)).join(",") + "]";

for (const vectorInExtensions of variants) {
  console.log(`\n=== vector in ${vectorInExtensions ? "extensions" : "public"} schema ===`);
  const { db, results } = await setup(dir, { vectorInExtensions });
  check("all migrations apply", results.every(([, r]) => r === "OK"));

  const fns = await db.query(`select p.oid::regprocedure::text sig from pg_proc p
     join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='hybrid_search_rrf'`);
  check("DB-03 single hybrid_search_rrf overload", fns.rows.length === 1, JSON.stringify(fns.rows.map((r) => r.sig)));
  const sig = fns.rows.find((r) => r.sig.endsWith(",text)"))?.sig;

  // Seed two users, one document + chunk each.
  await db.exec(`insert into auth.users values ('${A}'), ('${B}');`);
  const docs = {};
  for (const [u, word, i] of [[A, "alpha csv parser", 0], [B, "bravo csv secret", 1]]) {
    const d = await db.query(`insert into public.documents (user_id, file_name, storage_path, file_type)
      values ($1, $2, $3, 'TXT') returning id::text`, [u, `${word}.txt`, `${u}/${word}.txt`]);
    docs[u] = d.rows[0].id;
    await db.query(`insert into public.document_chunks (document_id, user_id, chunk_text, embedding, language, symbol_kind)
      values ($1, $2, $3, $4, 'python', 'function')`, [docs[u], u, word, vec(i)]);
  }

  // DB-04: lexical branch must use the indexed fts column.
  const src = (await db.query(`select prosrc from pg_proc where oid = '${sig}'::regprocedure`)).rows[0]?.prosrc ?? "";
  check("DB-04 RPC matches on indexed c.fts column", /\.fts\s*@@/.test(src) && !/to_tsvector\('english',\s*c\.chunk_text\)/.test(src));
  const idx = await db.query(`select indexdef from pg_indexes where tablename='document_chunks' and indexdef ilike '%gin%'`);
  check("DB-04 GIN index on fts exists", idx.rows.some((r) => /\(fts\)/.test(r.indexdef)), JSON.stringify(idx.rows.map((r) => r.indexdef)));

  // Behaviour + RLS isolation.
  const call = (args) => asUser(db, A, () => db.query(
    `select chunk_id, file_name, lexical_rank, vector_rank, rrf_score from public.hybrid_search_rrf(
       query_text => $1, query_embedding => $2::vector, match_limit => $3, rrf_k => $4, search_mode => $5,
       filter_language => $6, filter_symbol => $7)`, args));
  let r = await call(["csv", vec(0), 10, 60, "hybrid", null, null]);
  check("RLS: user A sees only own chunks", r.rows.length === 1 && r.rows[0].file_name.startsWith("alpha"), JSON.stringify(r.rows));
  check("hybrid row has both ranks", r.rows[0]?.lexical_rank == 1 && r.rows[0]?.vector_rank == 1);
  r = await call(["csv", null, 10, 60, "lexical", null, null]);
  check("lexical mode returns lexical-only rows", r.rows.length === 1 && r.rows[0].vector_rank === null);
  r = await call(["csv", vec(0), 10, 60, "hybrid", "PYTHON", "Function"]);
  check("filters are case-insensitive on input", r.rows.length === 1);

  // DB-05: parameter guards.
  try {
    r = await call(["csv", vec(0), 10, -1, "hybrid", null, null]);
    check("DB-05 rrf_k = -1 does not divide by zero", r.rows.length === 1);
  } catch (e) { check("DB-05 rrf_k = -1 does not divide by zero", false, e.message); }
  try {
    r = await call(["csv", vec(0), 10, null, "hybrid", null, null]);
    check("DB-05 rrf_k = NULL falls back to 60", r.rows.length === 1 && Math.abs(r.rows[0].rrf_score - 2 / 61) < 1e-9, JSON.stringify(r.rows[0]));
  } catch (e) { check("DB-05 rrf_k = NULL falls back to 60", false, e.message); }
  try {
    r = await call(["csv", vec(0), null, 60, "hybrid", null, null]);
    check("DB-05 match_limit = NULL is bounded", r.rows.length <= 10);
  } catch (e) { check("DB-05 match_limit = NULL is bounded", false, e.message); }

  // Search v2: server-side type filter, pagination, total count, score instrumentation.
  await db.query(`insert into public.documents (user_id, file_name, storage_path, file_type) values ($1, 'b.py', $2, 'PY')`, [A, `${A}/b.py`]);
  const pyDoc = (await db.query(`select id::text from public.documents where file_name = 'b.py'`)).rows[0].id;
  for (let i = 0; i < 5; i++) {
    await db.query(`insert into public.document_chunks (document_id, user_id, chunk_text, embedding, source_kind, language)
      values ($1, $2, $3, $4, 'code', 'python')`, [pyDoc, A, `csv reader ${i}`, vec(i + 2)]);
  }
  const v2 = (args) => asUser(db, A, () => db.query(
    `select file_type, lexical_rank, vector_rank, rrf_score, lexical_score, vector_similarity, candidate_count
     from public.hybrid_search_rrf(query_text => $1, query_embedding => $2::vector, match_limit => $3,
       match_offset => $4, filter_type => $5, search_mode => $6)`, args));
  r = await v2(["csv", vec(2), 10, 0, "PY", "hybrid"]);
  check("V2 filter_type restricts results server-side", r.rows.length === 5 && r.rows.every((x) => x.file_type === "PY"), JSON.stringify(r.rows.map((x) => x.file_type)));
  check("V2 candidate_count reports total hits", r.rows.every((x) => Number(x.candidate_count) === 5));
  check("V2 exposes lexical score and cosine similarity", r.rows[0].lexical_score > 0 && Math.abs(r.rows[0].vector_similarity - 1) < 1e-6, JSON.stringify(r.rows[0]));
  const page1 = await v2(["csv", vec(2), 2, 0, null, "hybrid"]);
  const page2 = await v2(["csv", vec(2), 2, 2, null, "hybrid"]);
  const all = await v2(["csv", vec(2), 10, 0, null, "hybrid"]);
  check("V2 offset pagination is consistent with the full ranking",
    JSON.stringify([...page1.rows, ...page2.rows].map((x) => x.rrf_score)) === JSON.stringify(all.rows.slice(0, 4).map((x) => x.rrf_score))
      && Number(page2.rows[0].candidate_count) === all.rows.length, `${all.rows.length} rows`);
  r = await v2(["csv", vec(2), 10, 0, "PDF", "hybrid"]);
  check("V2 type filter with no matching files returns nothing", r.rows.length === 0);

  // SEC: execute grants.
  const priv = await db.query(`select has_function_privilege('anon', '${sig}'::regprocedure, 'execute') anon,
     has_function_privilege('authenticated', '${sig}'::regprocedure, 'execute') auth`);
  check("SEC-RPC anon cannot execute hybrid_search_rrf", priv.rows[0].anon === false);
  check("SEC-RPC authenticated can execute hybrid_search_rrf", priv.rows[0].auth === true);

  // SEC: cross-tenant chunk insert must be rejected.
  let crossErr = null;
  try {
    await asUser(db, A, () => db.query(`insert into public.document_chunks (document_id, user_id, chunk_text)
      values ($1, $2, 'injected')`, [docs[B], A]));
  } catch (e) { crossErr = e.message; }
  check("SEC-CHUNK user A cannot attach chunks to user B's document", crossErr !== null, crossErr ?? "insert succeeded");
  let ownErr = null;
  try {
    await asUser(db, A, () => db.query(`insert into public.document_chunks (document_id, user_id, chunk_text)
      values ($1, $2, 'own chunk')`, [docs[A], A]));
  } catch (e) { ownErr = e.message; }
  check("SEC-CHUNK user A can still insert chunks for own document", ownErr === null, ownErr ?? "");

  // SEC: storage bucket size limit.
  const bucket = (await db.query(`select file_size_limit from storage.buckets where id='documents'`)).rows[0];
  check("SEC-STORAGE documents bucket has 20 MB size limit", Number(bucket?.file_size_limit) === 20 * 1024 * 1024, JSON.stringify(bucket));

  // PERF: legacy duplicate policies & indexes gone, owner policies retained.
  const pols = (await db.query(`select tablename, policyname from pg_policies where schemaname in ('public','storage')`)).rows;
  check("PERF legacy 'Users can…' policies dropped", !pols.some((p) => p.policyname.startsWith("Users can")), JSON.stringify(pols.filter((p) => p.policyname.startsWith("Users can")).map((p) => p.policyname)));
  check("iqa_* owner policies still present (14)", pols.filter((p) => p.policyname.startsWith("iqa_")).length === 14);
  // PERF: server-side analytics aggregation, scoped by RLS.
  await db.query(`insert into public.search_history (user_id, query_text, mode, latency_ms) values
    ($1,'q1','hybrid',10), ($1,'q2','lexical',30), ($2,'q3','semantic',500)`, [A, B]);
  const an = (await asUser(db, A, () => db.query(`select public.get_usage_analytics() as a`))).rows[0].a;
  check("PERF get_usage_analytics aggregates only the caller's rows",
    an.total_documents === 2 && an.total_searches === 2 && Number(an.avg_latency_ms) === 20 &&
    an.mode_breakdown.hybrid === 1 && an.mode_breakdown.lexical === 1 && !("semantic" in an.mode_breakdown) &&
    an.total_chunks === 7, JSON.stringify(an)); // A: 2 seed chunks + 5 v2 chunks (B's excluded)
  const anPriv = await db.query(`select has_function_privilege('anon', 'public.get_usage_analytics()', 'execute') anon`);
  check("SEC anon cannot execute get_usage_analytics", anPriv.rows[0].anon === false);
  await db.close();
}

console.log(`\n${failures ? failures + " check(s) FAILED" : "all checks passed"}`);
process.exit(failures ? 1 : 0);
