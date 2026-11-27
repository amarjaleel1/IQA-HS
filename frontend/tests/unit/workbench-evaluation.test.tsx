import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CompilerWorkbenchView } from "@/components/views/compiler-workbench-view";
import { EvaluationView } from "@/components/views/evaluation-view";
import { SearchView } from "@/components/views/search-view";
import { DEFAULT_SETTINGS } from "@/components/search-workspace";
import { toSearchResult } from "@/lib/api-client";
import { compile, printPredicate, type BoolIR } from "@/lib/compiler";
import { optimize } from "@/lib/compiler/optimizer";
import results from "@/data/evaluation-results.json";

describe("Compiler Workbench", () => {
  it("shows the real tokens of the query and every stage as compiled", () => {
    render(<CompilerWorkbenchView initialQuery="Find Python functions that process CSV files" onExecuteInSearch={vi.fn()} />);
    expect(screen.getByTestId("compile-status")).toHaveTextContent("Compiled");
    const tokens = screen.getByRole("table", { name: "Tokens" });
    expect(within(tokens).getAllByRole("row")).toHaveLength(1 + compile("Find Python functions that process CSV files").tokens.length);
    expect(within(tokens).getByText("LANGUAGE")).toBeInTheDocument();
  });

  it("recompiles on input and reports a located diagnostic, skipping later stages", async () => {
    render(<CompilerWorkbenchView initialQuery="" onExecuteInSearch={vi.fn()} />);
    await userEvent.type(screen.getByLabelText("Source query"), "find Python documents about indexing");
    expect(screen.getByTestId("compile-status")).toHaveTextContent("Failed in semantic analysis");
    const diags = screen.getByTestId("diagnostics");
    expect(within(diags).getByText("S004")).toBeInTheDocument();
    expect(within(diags).getByText(/line 1, col 6/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /Codegen/ }));
    expect(screen.getByTestId("stage-skipped")).toHaveTextContent("semantic analysis");
  });

  it("shows optimiser rewrites with before and after", async () => {
    render(<CompilerWorkbenchView initialQuery="python functions lang:python csv csv OR json csv" onExecuteInSearch={vi.fn()} />);
    await userEvent.click(screen.getByRole("tab", { name: /Optimiser/ }));
    const rewrites = screen.getByRole("list", { name: "Applied rewrites" });
    expect(within(rewrites).getByText("idempotence")).toBeInTheDocument();
    expect(within(rewrites).getByText("absorption")).toBeInTheDocument();
  });

  it("shows the exact RPC arguments produced by code generation and executes the query", async () => {
    const onExecute = vi.fn();
    render(<CompilerWorkbenchView initialQuery="lang:java auth -test" onExecuteInSearch={onExecute} />);
    await userEvent.click(screen.getByRole("tab", { name: /Codegen/ }));
    const code = screen.getByTestId("codegen-output").textContent!;
    expect(code).toContain('"query_text": "auth -test"');
    expect(code).toContain('"filter_language": "java"');
    await userEvent.click(screen.getByRole("button", { name: /Execute in Hybrid Search/ }));
    expect(onExecute).toHaveBeenCalledWith("lang:java auth -test");
  });

  it("supports arrow-key navigation between stage tabs", async () => {
    render(<CompilerWorkbenchView initialQuery="csv" onExecuteInSearch={vi.fn()} />);
    const lexerTab = screen.getByRole("tab", { name: /Lexer/ });
    lexerTab.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: /Parser/ })).toHaveAttribute("aria-selected", "true");
  });
});

describe("Evaluation Lab", () => {
  it("displays the metrics stored in the evaluation results file, unmodified", () => {
    render(<EvaluationView />);
    const table = screen.getByTestId("ev-summary-table");
    for (const s of results.summary) {
      const row = within(table).getByText(s.label).closest("tr")!;
      expect(row).toHaveTextContent(s.mrr.toFixed(3));
      expect(row).toHaveTextContent(s.precisionAt5.toFixed(3));
    }
  });

  it("can list every query, not only the disagreements", async () => {
    render(<EvaluationView />);
    await userEvent.click(screen.getByRole("checkbox"));
    const table = screen.getByTestId("ev-perquery-table");
    expect(within(table).getAllByRole("row")).toHaveLength(1 + results.queries);
  });

  it("results file is internally consistent (metrics recomputed from per-query rankings)", () => {
    for (const s of results.summary) {
      const runs = results.perQuery.map((q) => (q.runs as Record<string, { precisionAt5: number; reciprocalRank: number; top: Array<{ relevant: boolean }> }>)[s.id]);
      const mrr = runs.reduce((a, r) => a + r.reciprocalRank, 0) / runs.length;
      const p5 = runs.reduce((a, r) => a + r.top.filter((t) => t.relevant).length / 5, 0) / runs.length;
      expect(mrr).toBeCloseTo(s.mrr, 10);
      expect(p5).toBeCloseTo(s.precisionAt5, 10);
    }
  });
});

describe("ranking explanation", () => {
  it("derives the RRF contributions from the ranks the database returned", () => {
    const r = toSearchResult(
      {
        chunk_id: "1", document_id: "d", file_name: "a.py", storage_path: "u/a.py", file_type: "PY", source_kind: "code",
        chunk_text: "x", lexical_rank: 2, vector_rank: 1, rrf_score: 1 / 62 + 1 / 61, lexical_score: 0.1, vector_similarity: 0.8,
        candidate_count: 7,
      },
      60,
      3
    );
    expect(r.explain).toMatchObject({ position: 3, lexicalRank: 2, vectorRank: 1, lexicalScore: 0.1, vectorSimilarity: 0.8 });
    expect(r.explain!.lexicalContribution + r.explain!.vectorContribution).toBeCloseTo(r.explain!.rrfScore, 12);
  });

  it("renders the explanation table on demand", async () => {
    const r = toSearchResult(
      { chunk_id: "1", document_id: "d", file_name: "a.py", storage_path: "u/a.py", file_type: "PY", source_kind: "code",
        chunk_text: "def parse_csv(): pass", lexical_rank: null, vector_rank: 4, rrf_score: 1 / 64, lexical_score: null, vector_similarity: 0.5 },
      60,
      1
    );
    render(
      <SearchView
        query="csv" onQueryChange={vi.fn()} onExecuteSearch={vi.fn()} results={[r]} loading={false} error={null} latencyMs={1}
        executedMode="hybrid" onOpenPreview={vi.fn()} onOpenCompilerForQuery={vi.fn()} onNotify={vi.fn()} settings={DEFAULT_SETTINGS}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Why this rank?" }));
    const ex = screen.getByTestId("rank-explanation");
    expect(ex).toHaveTextContent("not matched");
    expect(ex).toHaveTextContent("cosine 0.5000");
    expect(ex).toHaveTextContent((1 / 64).toFixed(5));
  });
});

describe("optimiser soundness", () => {
  /** Evaluates a predicate over a set of lexemes (the meaning of full-text matching). */
  const evalP = (p: BoolIR, doc: Set<string>): boolean => {
    switch (p.op) {
      case "term":
      case "phrase":
        return doc.has(p.value.toLowerCase());
      case "not":
        return !evalP(p.arg, doc);
      case "and":
        return p.args.every((a) => evalP(a, doc));
      case "or":
        return p.args.some((a) => evalP(a, doc));
    }
  };

  it("never changes which documents match (exhaustive over a small vocabulary)", () => {
    const vocab = ["a", "b", "c"];
    const docs: Set<string>[] = [];
    for (let mask = 0; mask < 8; mask++) docs.push(new Set(vocab.filter((_, i) => mask & (1 << i))));
    const queries = ["a a", "A b a", "a a OR b", "a NOT NOT b", "a OR b a", "b a OR c c", "a -b a", "a OR b OR a c"];
    for (const q of queries) {
      const c = compile(q);
      expect(c.ok, q).toBe(true);
      const before = c.ir!.predicate;
      const after = optimize(c.ir!).ir.predicate;
      for (const d of docs) expect(evalP(after, d), `${q} on {${[...d]}}: ${printPredicate(before)} vs ${printPredicate(after)}`).toBe(evalP(before, d));
    }
  });
});
