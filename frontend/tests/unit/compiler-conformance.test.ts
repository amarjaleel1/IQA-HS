/**
 * Compiler conformance: the TypeScript compiler (used by the web app) and the Python
 * compiler (local CLI, tests/test_compiler_conformance.py) must produce the same results
 * for every case in conformance/compiler-cases.json.
 *
 * Regenerate after an intentional language change, then review the diff:
 *   UPDATE_CONFORMANCE=1 npx vitest run tests/unit/compiler-conformance.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compile, printFilters, printPredicate } from "@/lib/compiler";

const FILE = path.resolve(__dirname, "../../../conformance/compiler-cases.json");
type Case = { id: string; query: string } & Record<string, unknown>;
const data = JSON.parse(fs.readFileSync(FILE, "utf8")) as { description: string; cases: Case[] };

function observe(id: string, query: string): Case {
  const c = compile(query);
  const diag = (sev: string) => c.diagnostics.filter((d) => d.severity === sev).map((d) => `${d.code}@${d.line}:${d.column}`);
  if (!c.ok) {
    return { id, query, ok: false, failedStage: c.stages.find((s) => s.status === "failed")!.stage, errors: diag("error"), warnings: diag("warning") };
  }
  return {
    id,
    query,
    ok: true,
    warnings: diag("warning"),
    limit: c.optimizedIr!.limit,
    ir: { predicate: printPredicate(c.ir!.predicate), filters: printFilters(c.ir!) },
    optimized: {
      predicate: printPredicate(c.optimizedIr!.predicate),
      filters: printFilters(c.optimizedIr!),
      semanticText: c.optimizedIr!.semanticText,
    },
    rewrites: c.rewrites.map((r) => r.rule),
    websearch: c.output!.args.query_text,
  };
}

if (process.env.UPDATE_CONFORMANCE) {
  it("regenerates the golden file", () => {
    data.cases = data.cases.map((c) => observe(c.id, c.query));
    fs.writeFileSync(FILE, JSON.stringify(data, null, 2) + "\n");
  });
} else {
  describe("compiler conformance (TypeScript)", () => {
    it("has a meaningful number of cases", () => expect(data.cases.length).toBeGreaterThanOrEqual(50));
    for (const c of data.cases) {
      it(`${c.id}: ${JSON.stringify(c.query)}`, () => expect(observe(c.id, c.query)).toEqual(c));
    }
  });
}
