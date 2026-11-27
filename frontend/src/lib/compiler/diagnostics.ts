import type { Diagnostic, Severity, Span, Stage } from "./types";

/** 1-based line/column of a UTF-16 offset. */
export function positionOf(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

export function makeDiagnostic(
  source: string,
  d: { code: string; severity: Severity; stage: Stage; message: string; span: Span; hint?: string }
): Diagnostic {
  const { line, column } = positionOf(source, d.span.start);
  return { ...d, line, column, ...(d.hint ? { hint: d.hint } : {}) };
}

/** "line 1, col 7: message (hint)" — used for error messages outside the workbench. */
export function formatDiagnostic(d: Diagnostic): string {
  return `${d.code} at line ${d.line}, column ${d.column}: ${d.message}${d.hint ? ` ${d.hint}` : ""}`;
}
