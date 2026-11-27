"use client";

import React, { startTransition, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Check, Mic, MicOff, Search, Terminal, X } from "lucide-react";
import type { AppSettings, SearchMode, SearchResult, SourceKind, SourceType } from "@/types/search";
import type { Compilation, ResolvedFilter } from "@/lib/compiler";
import { printFilters } from "@/lib/compiler";
import { extractHighlightTerms, highlightText } from "@/lib/highlight";
import type { ToastTone } from "@/components/ui/toast";

export type SearchRequest = { kind: "all" | SourceKind; type: "ALL" | SourceType; page: number };
export const DEFAULT_REQUEST: SearchRequest = { kind: "all", type: "ALL", page: 0 };

interface SearchViewProps {
  query: string;
  onQueryChange: (q: string) => void;
  onExecuteSearch: (q: string, mode: SearchMode, request?: SearchRequest) => void;
  results: SearchResult[] | null;
  loading: boolean;
  error: string | null;
  /** Set when the query failed to compile; its diagnostics are shown instead of results. */
  compileError?: Compilation | null;
  latencyMs: number;
  compilation?: Compilation | null;
  totalHits?: number;
  request?: SearchRequest;
  pageSize?: number;
  relaxedFilters?: ResolvedFilter[];
  executedMode: SearchMode | null;
  onOpenPreview: (item: SearchResult) => void;
  onOpenCompilerForQuery: (q: string) => void;
  onNotify: (message: string, tone?: ToastTone) => void;
  settings: AppSettings;
}

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const MODES: Array<{ id: SearchMode; label: string; desc: string }> = [
  { id: "hybrid", label: "Hybrid RRF", desc: "Keyword + vector, fused by Reciprocal Rank Fusion" },
  { id: "semantic", label: "Semantic Only", desc: "pgvector cosine similarity of MiniLM embeddings" },
  { id: "lexical", label: "Keyword Only", desc: "PostgreSQL full-text search (ts_rank_cd)" },
];

const KIND_OPTIONS: Array<{ id: "all" | SourceKind; label: string }> = [
  { id: "all", label: "All" },
  { id: "code", label: "Source Code" },
  { id: "document", label: "Documents" },
];

const TYPE_OPTIONS: Array<"ALL" | SourceType> = ["ALL", "PY", "JS", "JAVA", "PDF", "DOCX", "TXT"];

/* ------------------------------------------------------------------ ranking explanation */

function RankExplanation({ r, next }: { r: SearchResult; next?: SearchResult }) {
  const e = r.explain;
  if (!e) return null;
  const total = e.lexicalContribution + e.vectorContribution || 1;
  const fmt = (n: number) => n.toFixed(5);
  return (
    <div className="explain" data-testid="rank-explanation">
      <div className="explain-bar" aria-hidden="true">
        <span className="explain-bar-lex" style={{ width: `${(e.lexicalContribution / total) * 100}%` }} />
        <span className="explain-bar-vec" style={{ width: `${(e.vectorContribution / total) * 100}%` }} />
      </div>
      <table className="data-table">
        <thead>
          <tr>
            <th>Retriever</th>
            <th className="num">Rank r</th>
            <th className="num">Raw score</th>
            <th className="num">1 / (k + r)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <span className="swatch swatch-lex" aria-hidden="true" /> Keyword (full-text)
            </td>
            <td className="num">{e.lexicalRank ?? "—"}</td>
            <td className="num">{e.lexicalScore !== null ? `ts_rank_cd ${e.lexicalScore.toFixed(4)}` : "not matched"}</td>
            <td className="num">{fmt(e.lexicalContribution)}</td>
          </tr>
          <tr>
            <td>
              <span className="swatch swatch-vec" aria-hidden="true" /> Semantic (vector)
            </td>
            <td className="num">{e.vectorRank ?? "—"}</td>
            <td className="num">{e.vectorSimilarity !== null ? `cosine ${e.vectorSimilarity.toFixed(4)}` : "not in candidates"}</td>
            <td className="num">{fmt(e.vectorContribution)}</td>
          </tr>
          <tr>
            <td colSpan={3}>
              <strong>RRF score</strong> (k = {e.k}) → position {e.position}
            </td>
            <td className="num">
              <strong>{fmt(e.rrfScore)}</strong>
            </td>
          </tr>
        </tbody>
      </table>
      {next?.explain && (
        <p className="explain-note">
          Ranked above position {next.explain.position} ({next.title}) by {fmt(e.rrfScore - next.explain.rrfScore)}
          {e.rrfScore === next.explain.rrfScore ? " (tie, broken by best single rank)" : ""}.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ view */

export function SearchView({
  query,
  onQueryChange,
  onExecuteSearch,
  results,
  loading,
  error,
  compileError = null,
  latencyMs,
  compilation = null,
  totalHits,
  request = DEFAULT_REQUEST,
  pageSize = 10,
  relaxedFilters = [],
  executedMode,
  onOpenPreview,
  onOpenCompilerForQuery,
  onNotify,
  settings,
}: SearchViewProps) {
  const [searchMode, setSearchMode] = useState<SearchMode>(settings.defaultSearchMode);
  const [kind, setKind] = useState<SearchRequest["kind"]>(request.kind);
  const [type, setType] = useState<SearchRequest["type"]>(request.type);
  const [sortOrder, setSortOrder] = useState<"relevance" | "title">("relevance");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [voiceActive, setVoiceActive] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => setSearchMode(settings.defaultSearchMode), [settings.defaultSearchMode]);
  useEffect(() => {
    setKind(request.kind);
    setType(request.type);
  }, [request.kind, request.type]);

  // Recognition callbacks outlive the render that created them: read the mode via a ref.
  const searchModeRef = useRef(searchMode);
  useEffect(() => {
    searchModeRef.current = searchMode;
  }, [searchMode]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      const recognition = recognitionRef.current;
      if (!recognition) return;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.stop();
      recognitionRef.current = null;
    },
    []
  );

  const hasSearched = results !== null;
  const executedQuery = compilation?.source ?? query.trim();

  /** Re-runs the last executed query with new server-side parameters. */
  const rerun = (patch: Partial<SearchRequest>, mode = searchMode) => {
    if (!hasSearched || !executedQuery) return;
    onExecuteSearch(executedQuery, mode, { kind, type, page: 0, ...patch });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) onExecuteSearch(query.trim(), searchMode, { kind, type, page: 0 });
  };

  const handleVoiceToggle = () => {
    if (voiceActive) {
      recognitionRef.current?.stop();
      setVoiceActive(false);
      return;
    }
    const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      onNotify("Voice input isn't supported in this browser. Try Chrome or Edge.", "error");
      return;
    }
    try {
      const recognition = new Ctor();
      recognition.lang = settings.voiceLanguage;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onresult = (event) => {
        const spoken = event.results[0]?.[0]?.transcript?.trim();
        if (spoken) {
          onQueryChange(spoken);
          onExecuteSearch(spoken, searchModeRef.current, { kind, type, page: 0 });
        }
      };
      recognition.onerror = (ev) => {
        setVoiceActive(false);
        onNotify(`Voice input failed: ${ev.error || "microphone unavailable or permission denied"}.`, "error");
      };
      recognition.onend = () => setVoiceActive(false);
      recognitionRef.current = recognition;
      recognition.start();
      setVoiceActive(true);
    } catch {
      setVoiceActive(false);
      onNotify("Could not start voice input. Check microphone permissions.", "error");
    }
  };

  const copyPath = async (path: string, id: string) => {
    try {
      await navigator.clipboard.writeText(path);
      startTransition(() => setCopiedId(id));
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        startTransition(() => setCopiedId(null));
      }, 2000);
    } catch {
      onNotify("Couldn't copy to the clipboard.", "error");
    }
  };

  const ordered = useMemo(() => {
    const list = results ?? [];
    return sortOrder === "title" ? [...list].sort((a, b) => a.title.localeCompare(b.title)) : list;
  }, [results, sortOrder]);

  const highlightTerms = useMemo(
    () =>
      settings.autoHighlight
        ? extractHighlightTerms(compilation?.optimizedIr?.semanticText || compilation?.source || query)
        : [],
    [settings.autoHighlight, compilation, query]
  );

  const total = totalHits ?? results?.length ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const firstIndex = request.page * pageSize + 1;

  return (
    <div className="page-container search">
      <header className="page-head">
        <div>
          <h1 className="page-title">Hybrid Search</h1>
          <p className="page-lede">
            Queries are compiled, then executed as one PostgreSQL call that ranks chunks by keyword match and vector
            similarity and fuses both rankings with Reciprocal Rank Fusion.
          </p>
        </div>
      </header>

      <form onSubmit={submit} className="search-form" role="search">
        <div className="search-input-box">
          <Search size={18} aria-hidden="true" />
          <input
            className="search-main-input"
            aria-label="Search query"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder='e.g. Find Python functions that process CSV files  ·  lang:java auth -test'
          />
          {query && (
            <button type="button" className="btn-icon" aria-label="Clear query" onClick={() => onQueryChange("")}>
              <X size={15} aria-hidden="true" />
            </button>
          )}
          {settings.enableVoiceInput && (
            <button
              type="button"
              className={`btn-icon${voiceActive ? " is-recording" : ""}`}
              aria-label={voiceActive ? "Stop listening" : "Search by voice"}
              title={voiceActive ? "Stop listening" : "Speak your query (browser speech recognition)"}
              onClick={handleVoiceToggle}
            >
              {voiceActive ? <MicOff size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
            </button>
          )}
          <button type="submit" className="btn-primary" disabled={!query.trim() || loading}>
            Search
          </button>
        </div>

        <div className="search-controls">
          <div className="control-group">
            <span className="eyebrow">Mode</span>
            <div className="segmented" role="group" aria-label="Search mode">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={searchMode === m.id}
                  title={m.desc}
                  onClick={() => {
                    setSearchMode(m.id);
                    rerun({}, m.id);
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <div className="control-group">
            <span className="eyebrow">Kind</span>
            <div className="segmented" role="group" aria-label="Kind filter">
              {KIND_OPTIONS.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  aria-pressed={kind === k.id}
                  onClick={() => {
                    setKind(k.id);
                    rerun({ kind: k.id });
                  }}
                >
                  {k.label}
                </button>
              ))}
            </div>
          </div>
          <div className="control-group">
            <label className="eyebrow" htmlFor="type-filter">
              Type
            </label>
            <select
              id="type-filter"
              className="select"
              value={type}
              onChange={(e) => {
                const t = e.target.value as SearchRequest["type"];
                setType(t);
                rerun({ type: t });
              }}
            >
              {TYPE_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {t === "ALL" ? "All types" : t}
                </option>
              ))}
            </select>
          </div>
          <div className="control-group">
            <span className="eyebrow">Order (this page)</span>
            <div className="segmented" role="group" aria-label="Sort">
              <button type="button" aria-pressed={sortOrder === "relevance"} onClick={() => setSortOrder("relevance")}>
                Relevance
              </button>
              <button type="button" aria-pressed={sortOrder === "title"} onClick={() => setSortOrder("title")}>
                Title (A–Z)
              </button>
            </div>
          </div>
        </div>
      </form>

      {compilation && hasSearched && !compileError && (
        <div className="compiled-line" data-testid="compiled-query">
          <span className="eyebrow">Compiled</span>
          <code>{compilation.output?.args.query_text}</code>
          <span className="wb-muted">filters: {compilation.optimizedIr ? printFilters(compilation.optimizedIr) : "∅"}</span>
          <button type="button" className="link-btn" onClick={() => onOpenCompilerForQuery(compilation.source)}>
            <Terminal size={13} aria-hidden="true" /> Open in Workbench
          </button>
        </div>
      )}

      {relaxedFilters.length > 0 && hasSearched && (
        <div className="callout" role="status" data-testid="relaxed-notice">
          No chunk matched the constraints inferred from your wording (
          {relaxedFilters.map((f) => `${f.field}=${f.value}`).join(", ")}), so they were relaxed. Use explicit filters
          such as <code>lang:python</code> to make a constraint mandatory.
        </div>
      )}

      <section aria-live="polite" aria-busy={loading} className="search-results">
        {compileError ? (
          <div className="callout callout-error" data-testid="search-compile-error">
            <strong>The query did not compile.</strong>
            <ul className="compile-errors">
              {compileError.diagnostics
                .filter((d) => d.severity === "error")
                .map((d, i) => (
                  <li key={i}>
                    <code>{d.code}</code> line {d.line}, col {d.column}: {d.message}{" "}
                    {d.hint && <span className="wb-muted">{d.hint}</span>}
                  </li>
                ))}
            </ul>
            <button type="button" className="btn-secondary" onClick={() => onOpenCompilerForQuery(compileError.source)}>
              <Terminal size={13} aria-hidden="true" /> Inspect in Compiler Workbench
            </button>
          </div>
        ) : error ? (
          <div className="callout callout-error" data-testid="search-error">
            <strong>Search failed.</strong> {error}
            <div className="callout-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => query.trim() && onExecuteSearch(query.trim(), searchMode, { kind, type, page: request.page })}
              >
                Try again
              </button>
            </div>
          </div>
        ) : loading && !hasSearched ? (
          <div className="skeleton-list" data-testid="search-loading">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton-card" />
            ))}
          </div>
        ) : !hasSearched ? (
          <div className="empty-state" data-testid="search-initial">
            <p>Run a query to see ranked chunks. Each result can explain how its rank was computed.</p>
          </div>
        ) : results!.length === 0 ? (
          <div className="empty-state" data-testid="search-empty">
            <p>
              <strong>No results.</strong> No indexed chunk matched this query
              {kind !== "all" || type !== "ALL" ? " with the selected filters" : ""}.
            </p>
          </div>
        ) : (
          <>
            <div className="result-summary" data-testid="result-summary">
              <span>
                <strong>
                  {firstIndex}–{firstIndex + results!.length - 1}
                </strong>{" "}
                of {total} candidate chunk{total === 1 ? "" : "s"}
              </span>
              <span className="wb-muted mono">
                {MODES.find((m) => m.id === (executedMode ?? searchMode))?.label} · {latencyMs} ms
              </span>
            </div>
            <ol className="result-list" style={{ opacity: loading ? 0.6 : 1 }}>
              {ordered.map((r, i) => {
                const next = sortOrder === "relevance" ? ordered[i + 1] : undefined;
                const isOpen = expanded === r.id;
                return (
                  <li key={r.id} className="result-card" data-testid="result-card">
                    <div className="result-head">
                      <span className="result-pos mono">{r.explain?.position ?? firstIndex + i}</span>
                      <div className="result-titles">
                        <h2 className="result-title">
                          <button type="button" className="link-btn" onClick={() => onOpenPreview(r)}>
                            {r.title}
                          </button>
                        </h2>
                        <div className="result-meta mono">
                          {r.fileName ?? r.path} · {r.location}
                        </div>
                      </div>
                      <span className={`badge badge-${r.kind === "code" ? "code" : "doc"}-${r.type.toLowerCase()}`}>{r.type}</span>
                    </div>
                    <pre className="result-snippet-box">{highlightText(r.preview.slice(0, 600), highlightTerms)}</pre>
                    <div className="result-foot">
                      <span className="mono">Score {r.score.toFixed(4)}</span>
                      {r.lexicalRank !== undefined && <span className="rank-pill">Keyword #{r.lexicalRank}</span>}
                      {r.semanticRank !== undefined && <span className="rank-pill">Semantic #{r.semanticRank}</span>}
                      {r.tags.slice(0, 4).map((t) => (
                        <span key={t} className="tag mono">
                          {t}
                        </span>
                      ))}
                      <span className="result-actions">
                        {r.explain && (
                          <button
                            type="button"
                            className="link-btn"
                            aria-expanded={isOpen}
                            onClick={() => setExpanded(isOpen ? null : r.id)}
                          >
                            Why this rank?
                          </button>
                        )}
                        <button type="button" className="link-btn" onClick={() => copyPath(r.path, r.id)} aria-label={`Copy path of ${r.title}`}>
                          {copiedId === r.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                          {copiedId === r.id ? "Copied" : "Path"}
                        </button>
                      </span>
                    </div>
                    {isOpen && <RankExplanation r={r} next={next} />}
                  </li>
                );
              })}
            </ol>
            {pageCount > 1 && (
              <nav className="pager" aria-label="Result pages">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={request.page === 0 || loading}
                  onClick={() => rerun({ page: request.page - 1 })}
                >
                  <ChevronLeft size={14} aria-hidden="true" /> Previous
                </button>
                <span className="mono">
                  Page {request.page + 1} of {pageCount}
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={request.page + 1 >= pageCount || loading}
                  onClick={() => rerun({ page: request.page + 1 })}
                >
                  Next <ChevronRight size={14} aria-hidden="true" />
                </button>
              </nav>
            )}
          </>
        )}
      </section>
    </div>
  );
}
