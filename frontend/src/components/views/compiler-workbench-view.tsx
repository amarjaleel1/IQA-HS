"use client";

import React, { useDeferredValue, useMemo, useState } from "react";
import { ArrowRight, BookText } from "lucide-react";
import {
  compile,
  printFilters,
  printPredicate,
  type Compilation,
  type Diagnostic,
  type ExprNode,
  type QueryNode,
  type Span,
  type Stage,
} from "@/lib/compiler";
import { GRAMMAR_EBNF, SEMANTIC_RULES } from "@/lib/compiler/grammar";

const STAGES: Array<{ id: Stage; label: string; short: string }> = [
  { id: "lexer", label: "Lexical analysis", short: "Lexer" },
  { id: "parser", label: "Syntax analysis", short: "Parser" },
  { id: "semantic", label: "Semantic analysis", short: "Semantic" },
  { id: "ir", label: "Intermediate representation", short: "IR" },
  { id: "optimizer", label: "Optimisation", short: "Optimiser" },
  { id: "codegen", label: "Code generation", short: "Codegen" },
];

/** Inputs chosen to exercise each stage, including deliberate errors. They are compiled live. */
const EXAMPLES: Array<{ label: string; query: string }> = [
  { label: "README example", query: "Find Python functions that process CSV files" },
  { label: "Boolean operators", query: 'find code about "rate limit" handling csv OR json -excel' },
  { label: "Optimisation", query: "python functions lang:python csv csv OR json csv" },
  { label: "Field filters", query: "type:pdf requirements NOT draft limit 5" },
  { label: "Semantic error", query: "find Python documents about indexing" },
  { label: "Syntax error", query: "(csv OR json) parser" },
  { label: "Lexical error", query: 'find "neural networks' },
];

type Highlight = { span: Span; tone: "focus" | "error" | "warning" } | null;

/* ------------------------------------------------------------------ source view */

function SourceView({ source, highlight }: { source: string; highlight: Highlight }) {
  if (!source) return <div className="wb-source wb-source-empty">∅ empty input</div>;
  if (!highlight) return <pre className="wb-source">{source}</pre>;
  const { start, end } = highlight.span;
  const s = Math.min(start, source.length);
  const e = Math.max(s, Math.min(end, source.length));
  return (
    <pre className="wb-source">
      {source.slice(0, s)}
      <mark className={`wb-mark wb-mark-${highlight.tone}`}>{source.slice(s, e) || " "}</mark>
      {source.slice(e)}
    </pre>
  );
}

/** Compiler-style rendering: the offending line with a caret under the span. */
function Caret({ source, d }: { source: string; d: Diagnostic }) {
  const lines = source.split("\n");
  const line = lines[d.line - 1] ?? "";
  const width = Math.max(1, Math.min(d.span.end, d.span.start + line.length) - d.span.start);
  return (
    <pre className="wb-caret" aria-hidden="true">
      {`${String(d.line).padStart(2)} | ${line}\n   | ${" ".repeat(d.column - 1)}^${"~".repeat(width - 1)}`}
    </pre>
  );
}

/* ------------------------------------------------------------------ AST tree */

function exprLabel(e: ExprNode): string {
  switch (e.kind) {
    case "Term":
      return `Term "${e.text}"`;
    case "Phrase":
      return `Phrase "${e.text}"`;
    case "Not":
      return "Not";
    case "Or":
      return `Or (${e.operands.length})`;
  }
}

function ExprTree({ node, onHover }: { node: ExprNode; onHover: (s: Span | null) => void }) {
  const children = node.kind === "Not" ? [node.operand] : node.kind === "Or" ? node.operands : [];
  return (
    <li>
      <button type="button" className="wb-node" onMouseEnter={() => onHover(node.span)} onFocus={() => onHover(node.span)} onMouseLeave={() => onHover(null)} onBlur={() => onHover(null)}>
        <span className="wb-node-kind">{exprLabel(node)}</span>
        <span className="wb-node-span">[{node.span.start}, {node.span.end})</span>
      </button>
      {children.length > 0 && (
        <ul>
          {children.map((c, i) => (
            <ExprTree key={i} node={c} onHover={onHover} />
          ))}
        </ul>
      )}
    </li>
  );
}

function AstTree({ ast, onHover }: { ast: QueryNode; onHover: (s: Span | null) => void }) {
  const leaf = (label: string, span: Span, key: string) => (
    <li key={key}>
      <button type="button" className="wb-node" onMouseEnter={() => onHover(span)} onFocus={() => onHover(span)} onMouseLeave={() => onHover(null)} onBlur={() => onHover(null)}>
        <span className="wb-node-kind">{label}</span>
        <span className="wb-node-span">[{span.start}, {span.end})</span>
      </button>
    </li>
  );
  return (
    <ul className="wb-tree" aria-label="Abstract syntax tree">
      <li>
        <span className="wb-node wb-node-root">Query</span>
        <ul>
          {ast.action && leaf(`Action ${ast.action.value}`, ast.action.span, "action")}
          {ast.targets.map((t, i) => leaf(`Target ${t.value}`, t.span, `t${i}`))}
          {ast.languages.map((l, i) => leaf(`Language ${l.value}`, l.span, `l${i}`))}
          {ast.filters.map((f, i) => leaf(`Filter ${f.field.value} = ${f.value.value}`, f.span, `f${i}`))}
          {ast.limits.map((l, i) => leaf(`Limit ${l.value}`, l.span, `n${i}`))}
          <li>
            <span className="wb-node wb-node-root">Body · AND of {ast.body.length} clause{ast.body.length === 1 ? "" : "s"}</span>
            <ul>
              {ast.body.map((e, i) => (
                <ExprTree key={i} node={e} onHover={onHover} />
              ))}
            </ul>
          </li>
        </ul>
      </li>
    </ul>
  );
}

/* ------------------------------------------------------------------ stage panels */

function StagePanel({ stage, c, onHover }: { stage: Stage; c: Compilation; onHover: (s: Span | null) => void }) {
  const status = c.stages.find((s) => s.stage === stage)?.status ?? "skipped";
  if (status === "skipped") {
    const failed = c.stages.find((s) => s.status === "failed");
    return (
      <p className="wb-muted" data-testid="stage-skipped">
        Not run: the {failed ? STAGES.find((s) => s.id === failed.stage)?.label.toLowerCase() : "previous"} stage reported errors.
      </p>
    );
  }

  switch (stage) {
    case "lexer":
      return (
        <div className="wb-table-wrap" tabIndex={0} role="region" aria-label="Token table (scrollable)">
          <table className="wb-table" aria-label="Tokens">
            <thead>
              <tr>
                <th>#</th>
                <th>Kind</th>
                <th>Lexeme</th>
                <th>Value</th>
                <th>Line:Col</th>
                <th>Span</th>
              </tr>
            </thead>
            <tbody>
              {c.tokens.map((t, i) => (
                <tr key={i} tabIndex={0} onMouseEnter={() => onHover(t.span)} onFocus={() => onHover(t.span)} onMouseLeave={() => onHover(null)} onBlur={() => onHover(null)}>
                  <td className="wb-num">{i}</td>
                  <td>
                    <span className={`wb-tok wb-tok-${t.kind.toLowerCase()}`}>{t.kind}</span>
                  </td>
                  <td className="wb-mono">{t.lexeme || "⟨eof⟩"}</td>
                  <td className="wb-mono">{t.value !== t.lexeme ? t.value : ""}</td>
                  <td className="wb-num">
                    {t.line}:{t.column}
                  </td>
                  <td className="wb-num">
                    [{t.span.start}, {t.span.end})
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "parser":
      return c.ast ? <AstTree ast={c.ast} onHover={onHover} /> : null;
    case "semantic":
      return c.semantic ? (
        <div className="wb-stack">
          <dl className="wb-kv">
            <dt>Action</dt>
            <dd>{c.semantic.action}</dd>
            <dt>Result limit</dt>
            <dd>{c.semantic.limit}</dd>
          </dl>
          <table className="wb-table" aria-label="Resolved constraints">
            <thead>
              <tr>
                <th>Field</th>
                <th>Value</th>
                <th>Origin</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {c.semantic.filters.length === 0 && (
                <tr>
                  <td colSpan={4} className="wb-muted">
                    No constraints: every indexed chunk is a candidate.
                  </td>
                </tr>
              )}
              {c.semantic.filters.map((f, i) => (
                <tr key={i} tabIndex={0} onMouseEnter={() => f.span && onHover(f.span)} onFocus={() => f.span && onHover(f.span)} onMouseLeave={() => onHover(null)} onBlur={() => onHover(null)}>
                  <td className="wb-mono">{f.field}</td>
                  <td className="wb-mono">{f.value}</td>
                  <td>{f.origin === "keyword" ? "inferred from keyword" : f.origin === "field" ? "explicit field:value" : "search panel"}</td>
                  <td className="wb-mono">{f.span ? c.source.slice(f.span.start, f.span.end) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <details className="wb-details">
            <summary>Semantic rules checked</summary>
            <ul className="wb-rules">
              {SEMANTIC_RULES.map((r) => (
                <li key={r.code}>
                  <code>{r.code}</code> {r.rule}
                </li>
              ))}
            </ul>
          </details>
        </div>
      ) : null;
    case "ir":
      return c.ir ? (
        <div className="wb-stack">
          <IrBlock title="Predicate (lexical)" value={printPredicate(c.ir.predicate)} />
          <IrBlock title="Filters" value={printFilters(c.ir)} />
          <IrBlock title="Semantic text (embedded)" value={c.ir.semanticText} />
          <IrBlock title="Fusion" value={`RRF, k = ${c.ir.fusion.k}, limit ${c.ir.limit}`} />
          <details className="wb-details">
            <summary>IR as data</summary>
            <pre className="wb-code">{JSON.stringify({ ...c.ir, filters: c.ir.filters.map((f) => `${f.field}=${f.value}`) }, null, 2)}</pre>
          </details>
        </div>
      ) : null;
    case "optimizer":
      return c.ir && c.optimizedIr ? (
        <div className="wb-stack">
          <div className="wb-diff">
            <div>
              <div className="wb-label">Before</div>
              <IrBlock title="Predicate" value={printPredicate(c.ir.predicate)} />
              <IrBlock title="Filters" value={printFilters(c.ir)} />
            </div>
            <div>
              <div className="wb-label">After</div>
              <IrBlock title="Predicate" value={printPredicate(c.optimizedIr.predicate)} changed={printPredicate(c.ir.predicate) !== printPredicate(c.optimizedIr.predicate)} />
              <IrBlock title="Filters" value={printFilters(c.optimizedIr)} changed={printFilters(c.ir) !== printFilters(c.optimizedIr)} />
            </div>
          </div>
          {c.rewrites.length === 0 ? (
            <p className="wb-muted">No rewrite applied: the IR is already in normal form.</p>
          ) : (
            <ol className="wb-rewrites" aria-label="Applied rewrites">
              {c.rewrites.map((r, i) => (
                <li key={i}>
                  <div>
                    <strong>{r.rule}</strong> <span className="wb-muted">{r.description}</span>
                  </div>
                  <code>{r.before}</code> <ArrowRight size={12} aria-label="becomes" /> <code>{r.after}</code>
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null;
    case "codegen":
      return c.output ? (
        <div className="wb-stack">
          <p className="wb-muted">
            The optimised IR becomes the argument object of the <code>{c.output.rpc}</code> PostgreSQL function. Values are sent as bound
            parameters; no SQL text is generated.
          </p>
          <pre className="wb-code" data-testid="codegen-output">
            {`supabase.rpc("${c.output.rpc}", ${JSON.stringify(
              {
                ...c.output.args,
                query_embedding: c.output.embeddingText ? `embed(${JSON.stringify(c.output.embeddingText)}) → vector(384)` : null,
              },
              null,
              2
            )})`}
          </pre>
        </div>
      ) : null;
  }
}

function IrBlock({ title, value, changed }: { title: string; value: string; changed?: boolean }) {
  return (
    <div className={`wb-ir${changed ? " wb-ir-changed" : ""}`}>
      <div className="wb-label">{title}</div>
      <code>{value || "—"}</code>
    </div>
  );
}

/* ------------------------------------------------------------------ view */

interface Props {
  initialQuery: string;
  onExecuteInSearch: (query: string) => void;
}

export function CompilerWorkbenchView({ initialQuery, onExecuteInSearch }: Props) {
  const [source, setSource] = useState(initialQuery);
  const deferred = useDeferredValue(source);
  const c = useMemo(() => compile(deferred), [deferred]);
  const [selected, setSelected] = useState<Stage>("lexer");
  const [hover, setHover] = useState<Span | null>(null);
  const [focusDiag, setFocusDiag] = useState<number | null>(null);
  const [showGrammar, setShowGrammar] = useState(false);

  const errors = c.diagnostics.filter((d) => d.severity === "error");
  const warnings = c.diagnostics.filter((d) => d.severity === "warning");
  const failed = c.stages.find((s) => s.status === "failed");
  const activeStage = selected;

  const highlight: Highlight = hover
    ? { span: hover, tone: "focus" }
    : focusDiag !== null && c.diagnostics[focusDiag]
    ? { span: c.diagnostics[focusDiag].span, tone: c.diagnostics[focusDiag].severity }
    : errors[0]
    ? { span: errors[0].span, tone: "error" }
    : null;

  const totalMs = c.stages.reduce((a, s) => a + s.durationMs, 0);

  return (
    <div className="page-container wb">
      <header className="page-head">
        <div>
          <h1 className="page-title">Compiler Workbench</h1>
          <p className="page-lede">Every panel below is the live output of the query compiler that the search engine runs.</p>
        </div>
        <button type="button" className="btn-secondary" onClick={() => setShowGrammar((v) => !v)} aria-expanded={showGrammar}>
          <BookText size={14} aria-hidden="true" /> Grammar
        </button>
      </header>

      {showGrammar && (
        <section className="wb-card" aria-label="Grammar">
          <pre className="wb-code wb-grammar">{GRAMMAR_EBNF}</pre>
        </section>
      )}

      <section className="wb-card" aria-label="Source">
        <label htmlFor="wb-input" className="wb-label">
          Source query
        </label>
        <textarea
          id="wb-input"
          className="wb-input"
          rows={2}
          spellCheck={false}
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setFocusDiag(null);
          }}
        />
        <div className="wb-examples" role="group" aria-label="Example inputs">
          {EXAMPLES.map((ex) => (
            <button key={ex.label} type="button" className="chip" onClick={() => setSource(ex.query)} aria-pressed={source === ex.query}>
              {ex.label}
            </button>
          ))}
        </div>
        <SourceView source={c.source} highlight={highlight} />
        <div className="wb-status" role="status" data-testid="compile-status">
          {c.ok ? (
            <span className="wb-ok">Compiled</span>
          ) : (
            <span className="wb-fail">
              Failed in {STAGES.find((s) => s.id === failed?.stage)?.label.toLowerCase()}
            </span>
          )}
          <span className="wb-muted">
            {errors.length} error{errors.length === 1 ? "" : "s"} · {warnings.length} warning{warnings.length === 1 ? "" : "s"} · {totalMs.toFixed(2)} ms
          </span>
          {c.ok && (
            <button type="button" className="btn-primary" onClick={() => onExecuteInSearch(c.source)}>
              Execute in Hybrid Search <ArrowRight size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </section>

      {c.diagnostics.length > 0 && (
        <section className="wb-card" aria-label="Diagnostics">
          <ul className="wb-diags" data-testid="diagnostics">
            {c.diagnostics.map((d, i) => (
              <li key={i} className={`wb-diag wb-diag-${d.severity}`}>
                <button type="button" onClick={() => setFocusDiag(i)} className="wb-diag-head">
                  <span className="wb-diag-sev">{d.severity}</span>
                  <code>{d.code}</code>
                  <span className="wb-muted">
                    {d.stage} · line {d.line}, col {d.column}
                  </span>
                </button>
                <div className="wb-diag-msg">{d.message}</div>
                <Caret source={c.source} d={d} />
                {d.hint && <div className="wb-diag-hint">{d.hint}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="wb-card wb-pipeline" aria-label="Compiler stages">
        <div className="wb-rail" role="tablist" aria-label="Compiler stages">
          {STAGES.map((s, i) => {
            const st = c.stages.find((x) => x.stage === s.id);
            const status = st?.status ?? "skipped";
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                id={`wb-tab-${s.id}`}
                aria-selected={activeStage === s.id}
                aria-controls="wb-panel"
                className={`wb-step wb-step-${status}`}
                onClick={() => setSelected(s.id)}
                onKeyDown={(e) => {
                  const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                  if (d) {
                    const next = STAGES[(i + d + STAGES.length) % STAGES.length];
                    setSelected(next.id);
                    document.getElementById(`wb-tab-${next.id}`)?.focus();
                  }
                }}
                tabIndex={activeStage === s.id ? 0 : -1}
              >
                <span className="wb-step-index">{i + 1}</span>
                <span className="wb-step-name">{s.short}</span>
                <span className="wb-step-meta">{status === "ok" ? `${st!.durationMs.toFixed(2)} ms` : status}</span>
              </button>
            );
          })}
        </div>
        <div id="wb-panel" role="tabpanel" aria-labelledby={`wb-tab-${activeStage}`} className="wb-panel">
          <h2 className="wb-panel-title">{STAGES.find((s) => s.id === activeStage)?.label}</h2>
          <StagePanel stage={activeStage} c={c} onHover={setHover} />
        </div>
      </section>
    </div>
  );
}
