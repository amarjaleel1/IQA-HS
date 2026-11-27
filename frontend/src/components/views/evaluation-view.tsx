"use client";

import React, { useMemo, useState } from "react";
import { Check, Minus } from "lucide-react";
import results from "@/data/evaluation-results.json";

type Run = {
  top: Array<{ file: string; relevant: boolean }>;
  firstRelevantRank: number | null;
  precisionAt5: number;
  reciprocalRank: number;
  recallAt5: number;
  queryText: string;
  filters: string;
  relaxed: boolean;
};
type QueryResult = { id: string; query: string; relevant: string[]; runs: Record<string, Run> };
type Summary = {
  id: string;
  label: string;
  mode: string;
  compiled: boolean;
  precisionAt5: number;
  mrr: number;
  recallAt5: number;
  zeroResultQueries: number;
};

const data = results as unknown as {
  generatedAt: string;
  runner: string;
  database: string;
  embeddingModel: string;
  corpus: { files: number; chunks: number; sha256: string };
  queries: number;
  cutoff: number;
  idealPrecisionAt5: number;
  rankingUnit: string;
  rrfK: number;
  summary: Summary[];
  paired: Array<{ against: string; hybridBetter: number; hybridWorse: number; tied: number }>;
  perQuery: QueryResult[];
};

const MAIN = ["lexical", "semantic", "hybrid"];
const fmt = (n: number) => n.toFixed(3);

function MetricBars({ metric, label, max }: { metric: "mrr" | "precisionAt5" | "recallAt5"; label: string; max: number }) {
  const rows = data.summary;
  const best = Math.max(...rows.map((r) => r[metric]));
  return (
    <figure className="ev-bars" aria-label={`${label} by strategy`}>
      <figcaption className="eyebrow">{label}</figcaption>
      {rows.map((r) => (
        <div key={r.id} className={`ev-bar-row${r.compiled ? "" : " ev-ablation"}`}>
          <span className="ev-bar-label">{r.label}</span>
          <span className="ev-bar-track">
            <span
              className={`ev-bar-fill ev-fill-${r.mode}${r[metric] === best ? " is-best" : ""}`}
              style={{ width: `${(r[metric] / max) * 100}%` }}
            />
          </span>
          <span className="ev-bar-value mono">{fmt(r[metric])}</span>
        </div>
      ))}
    </figure>
  );
}

export function EvaluationView() {
  const [onlyDisagreements, setOnlyDisagreements] = useState(true);
  const [open, setOpen] = useState<string | null>(null);

  const byId = Object.fromEntries(data.summary.map((s) => [s.id, s]));
  const hybrid = byId.hybrid;
  const semantic = byId.semantic;
  const lexical = byId.lexical;
  const pairedSem = data.paired.find((p) => p.against === "semantic");
  const lexRaw = byId["lexical-raw"];
  const hybRaw = byId["hybrid-raw"];

  const hybridWins = data.perQuery.filter((q) => q.runs.hybrid.reciprocalRank > q.runs.semantic.reciprocalRank);

  const rows = useMemo(
    () =>
      data.perQuery.filter((q) => {
        if (!onlyDisagreements) return true;
        const rr = MAIN.map((id) => q.runs[id].reciprocalRank);
        return Math.max(...rr) - Math.min(...rr) > 1e-9;
      }),
    [onlyDisagreements]
  );

  const best = (id: string, m: keyof Summary) => {
    const v = data.summary.map((s) => s[m] as number);
    return (byId[id][m] as number) === Math.max(...v);
  };

  return (
    <div className="page-container ev">
      <header className="page-head">
        <div>
          <h1 className="page-title">Evaluation Lab</h1>
          <p className="page-lede">
            Retrieval quality measured on a fixed, labelled benchmark. Every number below is computed from real rankings
            returned by <code>hybrid_search_rrf</code>; nothing is estimated or typed in.
          </p>
        </div>
        <div className="ev-run mono">
          <div>run {new Date(data.generatedAt).toISOString().slice(0, 16).replace("T", " ")} UTC</div>
          <div>corpus {data.corpus.sha256.slice(0, 12)}</div>
        </div>
      </header>

      <section className="ev-findings" aria-label="Findings">
        <div className="ev-stat">
          <span className="eyebrow">Hybrid MRR</span>
          <span className="ev-stat-value">{fmt(hybrid.mrr)}</span>
          <span className="wb-muted">
            semantic {fmt(semantic.mrr)} · keyword {fmt(lexical.mrr)}
          </span>
        </div>
        <div className="ev-stat">
          <span className="eyebrow">Hybrid vs semantic, per query</span>
          <span className="ev-stat-value">
            +{pairedSem?.hybridBetter} / −{pairedSem?.hybridWorse}
          </span>
          <span className="wb-muted">{pairedSem?.tied} ties out of {data.queries} queries</span>
        </div>
        <div className="ev-stat">
          <span className="eyebrow">Effect of compiling (keyword only)</span>
          <span className="ev-stat-value">
            {fmt(lexRaw.mrr)} → {fmt(lexical.mrr)}
          </span>
          <span className="wb-muted">
            MRR; zero-result queries {lexRaw.zeroResultQueries} → {lexical.zeroResultQueries}
          </span>
        </div>
        <div className="ev-stat">
          <span className="eyebrow">Hybrid P@{data.cutoff} / ideal</span>
          <span className="ev-stat-value">
            {fmt(hybrid.precisionAt5)} / {fmt(data.idealPrecisionAt5)}
          </span>
          <span className="wb-muted">most queries have one relevant file, capping P@5</span>
        </div>
      </section>

      <section className="wb-card" aria-labelledby="ev-summary">
        <h2 id="ev-summary" className="section-title">
          Strategies
        </h2>
        <div className="wb-table-wrap" tabIndex={0} role="region" aria-label="Strategy metrics (scrollable)">
          <table className="data-table" data-testid="ev-summary-table">
            <thead>
              <tr>
                <th>Strategy</th>
                <th>Query sent to the database</th>
                <th className="num">P@{data.cutoff}</th>
                <th className="num">MRR</th>
                <th className="num">Recall@{data.cutoff}</th>
                <th className="num">Zero-result queries</th>
              </tr>
            </thead>
            <tbody>
              {data.summary.map((s) => (
                <tr key={s.id} className={s.compiled ? "" : "ev-ablation"}>
                  <td>{s.label}</td>
                  <td className="wb-muted">{s.compiled ? "compiled (filters + boolean predicate)" : "raw sentence, no filters"}</td>
                  <td className={`num${best(s.id, "precisionAt5") ? " is-best" : ""}`}>{fmt(s.precisionAt5)}</td>
                  <td className={`num${best(s.id, "mrr") ? " is-best" : ""}`}>{fmt(s.mrr)}</td>
                  <td className={`num${best(s.id, "recallAt5") ? " is-best" : ""}`}>{fmt(s.recallAt5)}</td>
                  <td className="num">{s.zeroResultQueries}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="ev-charts">
          <MetricBars metric="mrr" label="Mean reciprocal rank" max={1} />
          <MetricBars metric="precisionAt5" label={`Precision@${data.cutoff} (ideal ${fmt(data.idealPrecisionAt5)})`} max={Math.max(data.idealPrecisionAt5, 0.01)} />
        </div>
      </section>

      <section className="wb-card" aria-labelledby="ev-reading">
        <h2 id="ev-reading" className="section-title">
          Reading the results
        </h2>
        <ul className="ev-notes">
          <li>
            Keyword search alone returns nothing for {lexical.zeroResultQueries} of {data.queries} queries:
            <code> websearch_to_tsquery</code> requires every term, so paraphrased questions rarely match verbatim. Hybrid
            search inherits the vector ranking for those queries.
          </li>
          <li>
            Hybrid ranks a relevant file higher than semantic search on {pairedSem?.hybridBetter} queries and lower on{" "}
            {pairedSem?.hybridWorse}
            {hybridWins.length > 0 && (
              <>
                {" "}
                ({hybridWins.map((q, i) => (
                  <React.Fragment key={q.id}>
                    {i > 0 && ", "}
                    <code>{q.query}</code>
                  </React.Fragment>
                ))}
                ): there the keyword ranker puts the file that contains the exact term first.
              </>
            )}
          </li>
          <li>
            Compiling the query improves keyword-only MRR from {fmt(lexRaw.mrr)} to {fmt(lexical.mrr)} (better on{" "}
            {data.perQuery.filter((q) => q.runs.lexical.reciprocalRank > q.runs["lexical-raw"].reciprocalRank).length}{" "}
            queries) because structural words (&ldquo;find&rdquo;, &ldquo;functions&rdquo;) are removed from the predicate and become filters. For hybrid
            search the effect on MRR is {hybRaw.mrr === hybrid.mrr ? "zero on this corpus" : `${fmt(hybrid.mrr - hybRaw.mrr)}`}: the
            vector ranking already finds these files.
          </li>
          <li>
            Limits: {data.queries} queries over {data.corpus.files} files is a small benchmark, and the labels were written by the
            authors of the corpus. Treat differences of one or two queries as indicative, not significant.
          </li>
        </ul>
      </section>

      <section className="wb-card" aria-labelledby="ev-perquery">
        <div className="section-head">
          <h2 id="ev-perquery" className="section-title">
            Per query
          </h2>
          <label className="ev-toggle">
            <input type="checkbox" checked={onlyDisagreements} onChange={(e) => setOnlyDisagreements(e.target.checked)} /> Only
            queries where keyword, semantic and hybrid disagree
          </label>
        </div>
        <div className="wb-table-wrap" tabIndex={0} role="region" aria-label="Per-query results (scrollable)">
          <table className="data-table" data-testid="ev-perquery-table">
            <thead>
              <tr>
                <th>Query</th>
                <th className="num">Keyword</th>
                <th className="num">Semantic</th>
                <th className="num">Hybrid</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((q) => {
                const isOpen = open === q.id;
                return (
                  <React.Fragment key={q.id}>
                    <tr>
                      <td>
                        <button type="button" className="link-btn" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : q.id)}>
                          <span className="mono wb-muted">{q.id}</span> {q.query}
                        </button>
                      </td>
                      {MAIN.map((id) => (
                        <td key={id} className="num" title="Rank of the first relevant file">
                          {q.runs[id].firstRelevantRank ?? "—"}
                        </td>
                      ))}
                    </tr>
                    {isOpen && (
                      <tr className="ev-detail">
                        <td colSpan={4}>
                          <div className="ev-detail-grid">
                            {MAIN.map((id) => (
                              <div key={id}>
                                <div className="eyebrow">{byId[id].label}</div>
                                <div className="mono wb-muted ev-sent">
                                  {q.runs[id].queryText}
                                  {q.runs[id].filters && ` · ${q.runs[id].filters}`}
                                  {q.runs[id].relaxed && " · relaxed"}
                                </div>
                                {q.runs[id].top.length === 0 ? (
                                  <p className="wb-muted">no results</p>
                                ) : (
                                  <ol className="ev-top">
                                    {q.runs[id].top.map((t) => (
                                      <li key={t.file} className={t.relevant ? "is-rel" : ""}>
                                        {t.relevant ? <Check size={12} aria-label="relevant" /> : <Minus size={12} aria-label="not relevant" />}{" "}
                                        <span className="mono">{t.file}</span>
                                      </li>
                                    ))}
                                  </ol>
                                )}
                              </div>
                            ))}
                          </div>
                          <p className="wb-muted">Relevant: {q.relevant.join(", ")}</p>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="wb-card" aria-labelledby="ev-method">
        <h2 id="ev-method" className="section-title">
          Method
        </h2>
        <dl className="wb-kv ev-method">
          <dt>Corpus</dt>
          <dd>
            {data.corpus.files} files in <code>evaluation/corpus</code>, {data.corpus.chunks} chunks, indexed with the app&apos;s own
            extractor and chunker
          </dd>
          <dt>Queries</dt>
          <dd>
            {data.queries} queries with binary file-level labels in <code>evaluation/queries.json</code>, written before any run
          </dd>
          <dt>Execution</dt>
          <dd>
            {data.database}; queries compiled by the same compiler as the app and executed through <code>hybrid_search_rrf</code>{" "}
            (RRF k = {data.rrfK})
          </dd>
          <dt>Embeddings</dt>
          <dd>{data.embeddingModel}</dd>
          <dt>Ranking unit</dt>
          <dd>{data.rankingUnit}</dd>
          <dt>Metrics</dt>
          <dd>
            P@{data.cutoff} = relevant files in the top {data.cutoff} / {data.cutoff}; reciprocal rank = 1 / rank of the first
            relevant file (0 if none in the ranking); MRR and averages over all queries
          </dd>
          <dt>Reproduce</dt>
          <dd>
            <code>npm --prefix supabase/tests ci &amp;&amp; npm --prefix frontend run evaluate</code>
          </dd>
        </dl>
      </section>
    </div>
  );
}
