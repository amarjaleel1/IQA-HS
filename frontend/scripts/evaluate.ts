/**
 * Evaluation Lab runner.
 *
 * Indexes evaluation/corpus with the application's own extractor + chunker, embeds every chunk
 * with the same MiniLM model the browser uses, loads everything into PostgreSQL (PGlite +
 * pgvector, all supabase/migrations applied) and runs every query in evaluation/queries.json
 * through the real pipeline: compile() → hybrid_search_rrf(...) with the code-generated
 * arguments. Metrics are computed from the returned rankings and the ground-truth labels.
 *
 *   npm --prefix ../supabase/tests ci          # PGlite (once)
 *   npm run evaluate                           # writes src/data/evaluation-results.json
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "@xenova/transformers";
import { compile, relaxInferredFilters, type Compilation } from "../src/lib/compiler";
import { extractFileInBrowser } from "../src/lib/extractors/client-extractors";
// Shared migration harness (PGlite is installed in supabase/tests).
// @ts-expect-error -- plain ESM module without type declarations
import { setup, asUser } from "../../supabase/tests/harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CORPUS = path.join(ROOT, "evaluation/corpus");
const QUERIES = path.join(ROOT, "evaluation/queries.json");
const OUT = path.join(ROOT, "frontend/src/data/evaluation-results.json");
const MODEL = "Xenova/all-MiniLM-L6-v2";
const USER = "00000000-0000-0000-0000-0000000000e1";
const K_CUTOFF = 5;
const CHUNK_DEPTH = 50; // chunks requested per query before collapsing to files

type Strategy = { id: string; label: string; mode: "lexical" | "semantic" | "hybrid"; compiled: boolean };
const STRATEGIES: Strategy[] = [
  { id: "lexical", label: "Keyword only", mode: "lexical", compiled: true },
  { id: "semantic", label: "Semantic only", mode: "semantic", compiled: true },
  { id: "hybrid", label: "Hybrid (RRF)", mode: "hybrid", compiled: true },
  { id: "lexical-raw", label: "Keyword, uncompiled query (ablation)", mode: "lexical", compiled: false },
  { id: "hybrid-raw", label: "Hybrid, uncompiled query (ablation)", mode: "hybrid", compiled: false },
];

type Row = { file_name: string; lexical_rank: number | null; vector_rank: number | null; rrf_score: number };

const vecLiteral = (v: number[]) => `[${v.join(",")}]`;

async function main() {
  env.allowLocalModels = false;
  if (process.env.HF_CACHE) env.cacheDir = process.env.HF_CACHE;
  const extractor = await pipeline("feature-extraction", MODEL, { quantized: true });
  const embed = async (text: string): Promise<number[]> => {
    const out = await extractor(text, { pooling: "mean", normalize: true });
    return Array.from(out.data as Float32Array);
  };

  const { db, results: migrations } = await setup(path.join(ROOT, "supabase/migrations"), { log: false });
  const failed = (migrations as Array<[string, string]>).filter(([, r]) => r !== "OK");
  if (failed.length) throw new Error(`migrations failed: ${JSON.stringify(failed)}`);
  await db.query(`insert into auth.users values ($1)`, [USER]);

  // ---- index the corpus with the app's extractor/chunker --------------------------------
  const files = fs.readdirSync(CORPUS).sort();
  const corpusHash = crypto.createHash("sha256");
  let chunkCount = 0;
  for (const name of files) {
    const bytes = fs.readFileSync(path.join(CORPUS, name));
    corpusHash.update(name).update(bytes);
    const extracted = await extractFileInBrowser(new File([bytes], name));
    const doc = await db.query(
      `insert into public.documents (user_id, file_name, storage_path, file_type, file_size, chunk_count, content_kind, status)
       values ($1, $2, $3, $4, $5, $6, $7, 'indexed') returning id::text`,
      [USER, name, `${USER}/${name}`, extracted.fileType, bytes.length, extracted.chunks.length, extracted.contentKind]
    );
    const docId = (doc.rows[0] as { id: string }).id;
    for (const [i, chunk] of extracted.chunks.entries()) {
      await db.query(
        `insert into public.document_chunks (document_id, user_id, chunk_index, chunk_text, source_kind, page_number,
           line_start, line_end, symbol_name, symbol_kind, language, identifiers, embedding)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::vector)`,
        [docId, USER, i, chunk.chunkText, chunk.sourceKind, chunk.pageNumber ?? null, chunk.lineStart ?? null,
          chunk.lineEnd ?? null, chunk.symbolName ?? null, chunk.symbolKind ?? null, chunk.language ?? null,
          chunk.identifiers ?? [], vecLiteral(await embed(chunk.chunkText))]
      );
      chunkCount++;
    }
  }

  // ---- run every query under every strategy ----------------------------------------------
  const { queries } = JSON.parse(fs.readFileSync(QUERIES, "utf8")) as {
    queries: Array<{ id: string; query: string; relevant: string[] }>;
  };

  const rpc = async (args: Record<string, unknown>, embedding: number[] | null): Promise<Row[]> =>
    asUser(db, USER, async () => {
      const r = await db.query(
        `select file_name, lexical_rank, vector_rank, rrf_score from public.hybrid_search_rrf(
           query_text => $1, query_embedding => $2::vector, match_limit => $3, filter_kind => $4,
           filter_language => $5, filter_symbol => $6, rrf_k => $7, search_mode => $8,
           match_offset => $9, filter_type => $10)`,
        [args.query_text, embedding ? vecLiteral(embedding) : null, args.match_limit, args.filter_kind,
          args.filter_language, args.filter_symbol, args.rrf_k, args.search_mode, args.match_offset, args.filter_type]
      );
      return r.rows as Row[];
    });

  const perQuery: Array<Record<string, unknown>> = [];
  const totals: Record<string, { p5: number; rr: number; r5: number; zero: number }> = {};
  for (const s of STRATEGIES) totals[s.id] = { p5: 0, rr: 0, r5: 0, zero: 0 };

  for (const q of queries) {
    const entry: Record<string, unknown> = { id: q.id, query: q.query, relevant: q.relevant, runs: {} };
    for (const s of STRATEGIES) {
      let rows: Row[];
      let compiledText: string;
      let filters: string;
      let relaxed = false;
      if (s.compiled) {
        let c: Compilation = compile(q.query, { mode: s.mode, pageSize: CHUNK_DEPTH });
        if (!c.ok) throw new Error(`${q.id} does not compile: ${c.diagnostics.map((d) => d.message).join("; ")}`);
        // The query's own `limit` must not truncate the evaluation depth.
        c = { ...c, output: { ...c.output!, args: { ...c.output!.args, match_limit: CHUNK_DEPTH } } };
        const emb = c.output!.embeddingText ? await embed(c.output!.embeddingText) : null;
        rows = await rpc(c.output!.args, emb);
        // Same zero-hit relaxation as ApiClient.search.
        if (rows.length === 0) {
          const r = relaxInferredFilters(c, { mode: s.mode, pageSize: CHUNK_DEPTH });
          if (r) {
            rows = await rpc({ ...r.output!.args, match_limit: CHUNK_DEPTH }, emb);
            relaxed = true;
            c = r;
          }
        }
        compiledText = c.output!.args.query_text;
        filters = c.optimizedIr!.filters.map((f) => `${f.field}=${f.value}`).join(", ");
      } else {
        // Ablation: the raw sentence goes straight to the database, no compilation.
        rows = await rpc(
          { query_text: q.query, match_limit: CHUNK_DEPTH, filter_kind: null, filter_language: null, filter_symbol: null,
            rrf_k: 60, search_mode: s.mode, match_offset: 0, filter_type: null },
          s.mode === "lexical" ? null : await embed(q.query)
        );
        compiledText = q.query;
        filters = "";
      }

      // Collapse chunk ranking to a file ranking (first occurrence wins).
      const ranking: string[] = [];
      for (const row of rows) if (!ranking.includes(row.file_name)) ranking.push(row.file_name);
      const top = ranking.slice(0, K_CUTOFF);
      const rel = new Set(q.relevant);
      const hits = top.filter((f) => rel.has(f)).length;
      const firstRel = ranking.findIndex((f) => rel.has(f));
      const p5 = hits / K_CUTOFF;
      const rr = firstRel === -1 ? 0 : 1 / (firstRel + 1);
      const r5 = hits / rel.size;
      totals[s.id].p5 += p5;
      totals[s.id].rr += rr;
      totals[s.id].r5 += r5;
      if (ranking.length === 0) totals[s.id].zero += 1;
      (entry.runs as Record<string, unknown>)[s.id] = {
        top: top.map((f) => ({ file: f, relevant: rel.has(f) })),
        firstRelevantRank: firstRel === -1 ? null : firstRel + 1,
        precisionAt5: p5,
        reciprocalRank: rr,
        recallAt5: r5,
        queryText: compiledText,
        filters,
        relaxed,
      };
    }
    perQuery.push(entry);
    process.stdout.write(".");
  }

  const n = queries.length;
  // Best achievable P@5 given the labels (most queries have a single relevant file).
  const idealPrecisionAt5 = queries.reduce((a, q) => a + Math.min(q.relevant.length, K_CUTOFF) / K_CUTOFF, 0) / n;
  const summary = STRATEGIES.map((s) => ({
    id: s.id,
    label: s.label,
    mode: s.mode,
    compiled: s.compiled,
    precisionAt5: totals[s.id].p5 / n,
    mrr: totals[s.id].rr / n,
    recallAt5: totals[s.id].r5 / n,
    zeroResultQueries: totals[s.id].zero,
  }));

  // Paired per-query comparison of hybrid against every other strategy (reciprocal rank).
  const rrOf = (q: Record<string, unknown>, id: string) =>
    ((q.runs as Record<string, { reciprocalRank: number }>)[id]).reciprocalRank;
  const paired = STRATEGIES.filter((s) => s.id !== "hybrid").map((s) => {
    let better = 0, worse = 0, tied = 0;
    for (const q of perQuery) {
      const d = rrOf(q, "hybrid") - rrOf(q, s.id);
      if (d > 1e-12) better++;
      else if (d < -1e-12) worse++;
      else tied++;
    }
    return { against: s.id, hybridBetter: better, hybridWorse: worse, tied };
  });

  const result = {
    generatedAt: new Date().toISOString(),
    runner: "frontend/scripts/evaluate.ts",
    database: "PGlite (PostgreSQL 16 + pgvector) with supabase/migrations applied",
    embeddingModel: `${MODEL} (quantized, mean pooling, L2-normalised; same as the browser)`,
    corpus: { files: files.length, chunks: chunkCount, sha256: corpusHash.digest("hex") },
    queries: n,
    cutoff: K_CUTOFF,
    idealPrecisionAt5,
    relevance: "binary, file level, evaluation/queries.json",
    rankingUnit: `chunks collapsed to files (first occurrence), top ${CHUNK_DEPTH} chunks requested`,
    rrfK: 60,
    summary,
    paired,
    perQuery,
  };
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
  console.log(`\nwrote ${path.relative(ROOT, OUT)}`);
  console.table(summary.map((s) => ({ strategy: s.label, "P@5": s.precisionAt5.toFixed(3), MRR: s.mrr.toFixed(3), "R@5": s.recallAt5.toFixed(3), zero: s.zeroResultQueries })));
  console.table(paired);
  await db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
