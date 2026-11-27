"use client";

import React, { useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import type { IndexedFile, SearchHistoryEntry } from "@/types/search";
import type { AnalyticsResponse } from "@/lib/api-client";
import { compile, printFilters, printPredicate } from "@/lib/compiler";
import { sampleQueries } from "@/data/example-queries";
import evaluation from "@/data/evaluation-results.json";
import type { NavItem } from "../shell/sidebar";

interface OverviewViewProps {
  metrics: AnalyticsResponse | null;
  files: IndexedFile[] | null;
  recentHistory: SearchHistoryEntry[] | null;
  onNavigate: (view: NavItem) => void;
  onExecuteSearch: (query: string) => void;
}

/** The demonstration path through the application, in order. */
const JOURNEY: Array<{ step: string; title: string; body: string; view: NavItem; action: string }> = [
  {
    step: "01",
    title: "Write a query",
    body: "Natural language, quoted phrases, OR, NOT, and field filters such as lang:python or type:pdf.",
    view: "workbench",
    action: "Open the workbench",
  },
  {
    step: "02",
    title: "Lex and parse it",
    body: "Tokens with line and column, then an abstract syntax tree from a recursive-descent parser for a documented EBNF grammar.",
    view: "workbench",
    action: "Inspect tokens and AST",
  },
  {
    step: "03",
    title: "Check its meaning",
    body: "Semantic analysis resolves keywords into typed constraints and rejects contradictions with located diagnostics.",
    view: "workbench",
    action: "See diagnostics",
  },
  {
    step: "04",
    title: "Lower and optimise",
    body: "A boolean IR is simplified by case folding, idempotence, absorption and implied-filter elimination.",
    view: "workbench",
    action: "Compare before and after",
  },
  {
    step: "05",
    title: "Execute",
    body: "Code generation produces the exact arguments of one PostgreSQL function that runs full-text and vector search.",
    view: "search",
    action: "Run a search",
  },
  {
    step: "06",
    title: "Explain the ranking",
    body: "Each result shows its keyword rank, vector rank, raw scores and the Reciprocal Rank Fusion arithmetic.",
    view: "search",
    action: "Open “Why this rank?”",
  },
  {
    step: "07",
    title: "Measure quality",
    body: "Precision@5 and MRR for keyword, semantic and hybrid retrieval on a labelled benchmark.",
    view: "evaluation",
    action: "Open the Evaluation Lab",
  },
];

export function OverviewView({ metrics, files, recentHistory, onNavigate, onExecuteSearch }: OverviewViewProps) {
  const [draft, setDraft] = useState(sampleQueries[0]);
  const preview = useMemo(() => compile(draft), [draft]);
  const hybrid = evaluation.summary.find((s) => s.id === "hybrid");
  const semantic = evaluation.summary.find((s) => s.id === "semantic");
  const lexical = evaluation.summary.find((s) => s.id === "lexical");

  return (
    <div className="page-container ov">
      <header className="ov-hero">
        <p className="eyebrow">Compiler Construction · Information Retrieval</p>
        <h1 className="ov-title">A query compiler in front of a hybrid search engine.</h1>
        <p className="page-lede">
          Search boxes usually pass raw text to a database. Here every query is compiled first: it is tokenised, parsed
          against a grammar, checked, lowered to an intermediate representation, optimised, and translated into one
          parameterised call that combines keyword and semantic retrieval. Users get precise filters, boolean operators and
          error messages that point at the mistake; the engine gets a smaller, cleaner request.
        </p>
      </header>

      <section className="ov-try wb-card" aria-label="Try the compiler">
        <label className="wb-label" htmlFor="ov-query">
          Try it: compiled as you type
        </label>
        <form
          className="ov-try-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (preview.ok) onExecuteSearch(draft);
          }}
        >
          <input id="ov-query" className="wb-input" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
          <button type="submit" className="btn-primary" disabled={!preview.ok}>
            Search <ArrowRight size={14} aria-hidden="true" />
          </button>
        </form>
        <div className="ov-examples" role="group" aria-label="Example queries">
          {sampleQueries.map((q) => (
            <button key={q} type="button" className="chip" aria-pressed={draft === q} onClick={() => setDraft(q)}>
              {q}
            </button>
          ))}
        </div>
        <dl className="ov-compiled" data-testid="overview-compiled">
          {preview.ok ? (
            <>
              <dt>Predicate</dt>
              <dd className="mono">{printPredicate(preview.optimizedIr!.predicate)}</dd>
              <dt>Filters</dt>
              <dd className="mono">{printFilters(preview.optimizedIr!)}</dd>
              <dt>Database call</dt>
              <dd className="mono">hybrid_search_rrf(query_text =&gt; {JSON.stringify(preview.output!.args.query_text)}, …)</dd>
            </>
          ) : (
            <>
              <dt>Error</dt>
              <dd>
                {preview.diagnostics
                  .filter((d) => d.severity === "error")
                  .map((d) => `${d.code} (col ${d.column}): ${d.message}`)
                  .join(" · ")}
              </dd>
            </>
          )}
        </dl>
      </section>

      <section aria-labelledby="ov-journey">
        <h2 id="ov-journey" className="section-title">
          Demonstration path
        </h2>
        <ol className="ov-journey">
          {JOURNEY.map((j) => (
            <li key={j.step}>
              <span className="ov-step mono">{j.step}</span>
              <div>
                <h3>{j.title}</h3>
                <p>{j.body}</p>
                <button type="button" className="link-btn" onClick={() => onNavigate(j.view)}>
                  {j.action} <ArrowRight size={12} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="ov-facts" aria-label="Current state">
        <div className="ev-stat">
          <span className="eyebrow">Your index</span>
          <span className="ev-stat-value">{files === null ? "—" : files.length}</span>
          <span className="wb-muted">
            {files === null ? "Supabase unavailable" : `files · ${metrics ? metrics.totalChunks : "—"} chunks`}
          </span>
        </div>
        <div className="ev-stat">
          <span className="eyebrow">Your searches</span>
          <span className="ev-stat-value">{metrics ? metrics.totalSearches : "—"}</span>
          <span className="wb-muted">{metrics ? `avg ${metrics.avgLatencyMs} ms` : "Supabase unavailable"}</span>
        </div>
        <div className="ev-stat">
          <span className="eyebrow">Benchmark MRR</span>
          <span className="ev-stat-value">{hybrid ? hybrid.mrr.toFixed(3) : "—"}</span>
          <span className="wb-muted">
            hybrid · semantic {semantic?.mrr.toFixed(3)} · keyword {lexical?.mrr.toFixed(3)} · {evaluation.queries} queries
          </span>
        </div>
      </section>

      {files && files.length > 0 && (
        <section className="wb-card" aria-labelledby="ov-files">
          <div className="section-head">
            <h2 id="ov-files" className="section-title">
              Recently indexed
            </h2>
            <button type="button" className="link-btn" onClick={() => onNavigate("library")}>
              Library <ArrowRight size={12} aria-hidden="true" />
            </button>
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>File</th>
                <th>Type</th>
                <th className="num">Chunks</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {files.slice(0, 5).map((f) => (
                <tr key={f.id}>
                  <td className="mono">{f.name}</td>
                  <td>{f.type}</td>
                  <td className="num">{f.chunks}</td>
                  <td>{f.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {recentHistory && recentHistory.length > 0 && (
        <section className="wb-card" aria-labelledby="ov-history">
          <h2 id="ov-history" className="section-title">
            Recent searches
          </h2>
          <ul className="ov-history">
            {recentHistory.slice(0, 5).map((h) => (
              <li key={h.id}>
                <button type="button" className="link-btn" onClick={() => onExecuteSearch(h.query)}>
                  {h.query}
                </button>
                <span className="wb-muted mono">
                  {h.mode} · {h.resultsCount} hits · {h.latencyMs} ms
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
