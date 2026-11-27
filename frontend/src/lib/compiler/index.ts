import { generate } from "./codegen";
import { makeDiagnostic } from "./diagnostics";
import { DEFAULT_RRF_K, lower } from "./ir";
import { lex } from "./lexer";
import { optimize, optimizeFilters } from "./optimizer";
import { parse } from "./parser";
import { analyze } from "./semantic";
import type { Compilation, CompileOptions, Stage, StageResult } from "./types";

export * from "./types";
export { formatDiagnostic } from "./diagnostics";
export { printPredicate, printFilters } from "./ir";
export { toWebsearch } from "./codegen";
export { FIELD_ALIASES, FIELD_VALUES, MAX_LIMIT } from "./semantic";

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Compiler driver: lexer → parser → semantic analysis → IR → optimiser → code generation.
 * Every stage runs on the previous stage's real output; the first stage that reports an
 * error stops the pipeline and the remaining stages are marked "skipped".
 */
export function compile(source: string, options: CompileOptions = {}): Compilation {
  const stages: StageResult[] = [];
  const result: Compilation = {
    source,
    ok: false,
    diagnostics: [],
    stages,
    tokens: [],
    ast: null,
    semantic: null,
    ir: null,
    optimizedIr: null,
    rewrites: [],
    output: null,
  };
  const order: Stage[] = ["lexer", "parser", "semantic", "ir", "optimizer", "codegen"];
  const skipRest = (from: number) => {
    for (const s of order.slice(from)) stages.push({ stage: s, status: "skipped", durationMs: 0 });
  };
  const timed = <T,>(fn: () => T): [T, number] => {
    const t0 = now();
    const v = fn();
    return [v, +(now() - t0).toFixed(3)];
  };
  const hasError = () => result.diagnostics.some((d) => d.severity === "error");

  const [lexed, tLex] = timed(() => lex(source));
  result.tokens = lexed.tokens;
  result.diagnostics.push(...lexed.diagnostics);
  stages.push({ stage: "lexer", status: hasError() ? "failed" : "ok", durationMs: tLex });
  if (hasError()) return skipRest(1), result;

  const [parsed, tParse] = timed(() => parse(lexed.tokens, source));
  result.ast = parsed.ast;
  result.diagnostics.push(...parsed.diagnostics);
  stages.push({ stage: "parser", status: hasError() ? "failed" : "ok", durationMs: tParse });
  if (hasError()) return skipRest(2), result;

  const [sem, tSem] = timed(() => analyze(parsed.ast, source, options));
  result.semantic = sem.model;
  result.diagnostics.push(...sem.diagnostics);
  stages.push({ stage: "semantic", status: hasError() ? "failed" : "ok", durationMs: tSem });
  if (hasError() || !sem.model) return skipRest(3), result;

  const model = sem.model;
  const [lowered, tIr] = timed(() => lower(model, options.rrfK ?? DEFAULT_RRF_K));
  result.ir = lowered;
  stages.push({ stage: "ir", status: "ok", durationMs: tIr });

  const [opt, tOpt] = timed(() => optimize(lowered));
  result.optimizedIr = opt.ir;
  result.rewrites = opt.rewrites;
  for (const d of opt.diagnostics) {
    result.diagnostics.push(makeDiagnostic(source, { ...d, span: { start: 0, end: source.length } }));
  }
  stages.push({ stage: "optimizer", status: "ok", durationMs: tOpt });

  const [out, tGen] = timed(() => generate(result.optimizedIr!, options));
  result.output = out;
  stages.push({ stage: "codegen", status: "ok", durationMs: tGen });
  result.ok = true;
  return result;
}

/**
 * Zero-hit relaxation: the same compilation without the constraints the compiler *inferred*
 * from keywords ("python functions"). Explicit field:value and UI filters are kept.
 * Returns null when there is nothing to relax.
 */
export function relaxInferredFilters(c: Compilation, options: CompileOptions = {}): Compilation | null {
  if (!c.ok || !c.optimizedIr || !c.semantic) return null;
  if (!c.semantic.filters.some((f) => f.origin === "keyword")) return null;
  // Re-derive from the semantic model: an explicit constraint may have been folded into an
  // inferred one by the optimiser (UI kind=code is implied by an inferred symbol=function).
  const kept = optimizeFilters(c.semantic.filters.filter((f) => f.origin !== "keyword"));
  const optimizedIr = { ...c.optimizedIr, filters: kept };
  return { ...c, optimizedIr, output: generate(optimizedIr, options) };
}
