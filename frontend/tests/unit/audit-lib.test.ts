/**
 * Library regression tests for audit findings API-06, API-07, API-08 and the independently
 * found TypeScript compiler defects NEW-03..NEW-06 (see AUDIT_REMEDIATION.md).
 */
import { describe, expect, it, vi } from "vitest";
import zlib from "zlib";
import { compile } from "@/lib/compiler";
import { lex } from "@/lib/compiler/lexer";

const topic = (q: string) => compile(q).optimizedIr!.semanticText;
import { chunkSourceCode } from "@/lib/chunking/chunker";
import { extractBasicPdfText, scanPdfStrings } from "@/lib/extractors/client-extractors";

const pipelineMock = vi.hoisted(() => vi.fn());
vi.mock("@xenova/transformers", () => ({ pipeline: pipelineMock, env: {} }));

describe("TypeScript query compiler", () => {
  it("NEW-03: a later target word does not overwrite the first (README flagship query)", () => {
    const c = compile("Find Python functions that process CSV files");
    expect(c.ast?.targets.map((t) => t.value)).toEqual(["function"]);
    expect(topic("Find Python functions that process CSV files")).toBe("process csv files");
    expect(c.output?.args).toMatchObject({ filter_language: "python", filter_symbol: "function" });
  });

  it("NEW-04: numbers stay in the topic and digit-led words are not split", () => {
    expect(topic("find code for error 404 handler")).toBe("error 404 handler");
    expect(topic("find code for 2fa login")).toBe("2fa login");
    expect(compile("find code about parsing limit 25").optimizedIr!.limit).toBe(25);
    expect(topic("find code about parsing limit 25")).toBe("parsing");
  });

  it("NEW-05: non-ASCII words are kept whole", () => {
    expect(topic("find notes about naïve bayes")).toBe("naïve bayes");
    expect(topic("find notes about café menus")).toBe("café menus");
    expect(topic("find notes about 日本語")).toBe("日本語");
    expect(lex("naïve").tokens.map((t) => t.kind)).toEqual(["WORD", "EOF"]);
  });

  it("NEW-06: keyword/relation words inside the topic are kept", () => {
    expect(topic("find functions that get user profiles")).toBe("get user profiles");
    expect(topic("search code about rate limit handling")).toBe("rate limit handling");
    const c = compile("find functions that create class instances");
    expect(c.ast?.targets.map((t) => t.value)).toEqual(["function"]);
    expect(topic("find functions that create class instances")).toBe("create class instances");
  });

  it("keeps quoted phrases quoted for websearch_to_tsquery", () => {
    expect(compile('find notes about "neural networks"').output?.args.query_text).toBe('"neural networks"');
  });

  it("API-08: stages report measured timings and the real retrieval stack", () => {
    const c = compile("find csv");
    expect(c.stages.every((s) => s.status === "ok" && s.durationMs >= 0)).toBe(true);
    expect(c.output?.rpc).toBe("hybrid_search_rrf");
    expect(JSON.stringify(c)).not.toMatch(/FTS5|FAISS|SQLite/i);
  });
});

describe("API-07: code chunk symbol detection", () => {
  it("does not label plain variables or fields as functions", () => {
    const [c1] = chunkSourceCode("const MAX_SIZE = 5;\nlet counter = 0;\n", "a.js", "javascript");
    expect(c1.symbolKind).toBeUndefined();
    const [c2] = chunkSourceCode("private int count;\npublic static final String NAME = \"x\";\n", "A.java", "java");
    expect(c2.symbolKind).toBeUndefined();
  });

  it("detects real function definitions", () => {
    expect(chunkSourceCode("def load(path):\n  pass\n", "a.py", "python")[0].symbolName).toBe("load");
    expect(chunkSourceCode("const handler = async (req) => { return 1 }", "a.js", "javascript")[0].symbolName).toBe("handler");
    expect(chunkSourceCode("const f = function () {}", "a.js", "javascript")[0].symbolName).toBe("f");
    expect(chunkSourceCode("export async function fetchUser(id) {}", "a.js", "javascript")[0].symbolName).toBe("fetchUser");
    expect(chunkSourceCode("public String getName() { return name; }", "A.java", "java")[0].symbolName).toBe("getName");
    expect(chunkSourceCode("const x = 1;\nfunction later() {}", "a.js", "javascript")[0].symbolName).toBe("later");
  });

  it("does not treat 'subclass' as a class definition", () => {
    const [c] = chunkSourceCode("# a subclass of nothing\nx = 1\n", "a.py", "python");
    expect(c.symbolKind).toBeUndefined();
  });

  it("collects identifiers per chunk, so later chunks of long files are not starved", () => {
    const lines = Array.from({ length: 600 }, (_, i) => `value_${i} = compute_${i}()`);
    const chunks = chunkSourceCode(lines.join("\n"), "big.py", "python");
    expect(chunks.length).toBeGreaterThan(2);
    const last = chunks[chunks.length - 1];
    expect(last.identifiers.length).toBeGreaterThan(0);
    expect(last.identifiers.every((id) => last.chunkText.includes(id))).toBe(true);
  });
});

describe("API-08: PDF literal strings", () => {
  it("keeps balanced nested parentheses and escaped parentheses", () => {
    expect(scanPdfStrings("BT (f(x) = (a+b)) Tj ET")).toEqual(["f(x) = (a+b)"]);
    expect(scanPdfStrings("(a \\(b\\) c) Tj")).toEqual(["a (b) c"]);
  });

  it("decodes escapes, octal codes and line continuations", () => {
    expect(scanPdfStrings("(line\\none) Tj")).toEqual(["line\none"]);
    expect(scanPdfStrings("(caf\\351) Tj")).toEqual(["café"]);
    expect(scanPdfStrings("(back\\\\slash) Tj")).toEqual(["back\\slash"]);
    expect(scanPdfStrings("(con\\\ntinued) Tj")).toEqual(["continued"]);
  });

  it("reads hex strings and TJ arrays in order, skipping dictionaries", () => {
    expect(scanPdfStrings("<< /Type /Font >> [(Hel) -20 (lo)] TJ <48656C6C6F> Tj")).toEqual(["Hel", "lo", "Hello"]);
  });

  it("extracts a FlateDecode stream whose text contains parentheses", async () => {
    const content = "BT /F1 12 Tf (Call parse\\(path\\) to (re)load) Tj ET";
    const compressed = zlib.deflateSync(Buffer.from(content));
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\r\n"),
      compressed,
      Buffer.from("\r\nendstream\nendobj\n%%EOF"),
    ]);
    const text = await extractBasicPdfText(pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength));
    expect(text).toContain("Call parse(path) to (re)load");
  });
});

describe("API-06: web embedder", () => {
  it("returns null (not a zero vector) for blank text, without loading the model", async () => {
    vi.resetModules();
    pipelineMock.mockReset();
    const { embedText, embedBatch } = await import("@/lib/embeddings/web-embedder");
    expect(await embedText("   ")).toBeNull();
    expect(pipelineMock).not.toHaveBeenCalled();

    const fake = vi.fn(async () => ({ data: Float32Array.from([0.6, 0.8]), dims: [1, 2] }));
    pipelineMock.mockResolvedValue(fake);
    expect(await embedBatch(["a", "  ", "b"])).toEqual([
      [expect.closeTo(0.6), expect.closeTo(0.8)],
      null,
      [expect.closeTo(0.6), expect.closeTo(0.8)],
    ]);
  });

  it("retries the model load after a failure instead of caching the rejection", async () => {
    vi.resetModules();
    pipelineMock.mockReset();
    const fake = vi.fn(async () => ({ data: Float32Array.from([1]), dims: [1, 1] }));
    pipelineMock.mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce(fake);
    const { getWebEmbedder } = await import("@/lib/embeddings/web-embedder");
    await expect(getWebEmbedder()).rejects.toThrow("network down");
    await expect(getWebEmbedder()).resolves.toBe(fake);
    expect(pipelineMock).toHaveBeenCalledTimes(2);
  });
});

describe("dialog focus trap", () => {
  it("wraps Shift+Tab / Tab when focus is on the dialog container itself", async () => {
    const React = await import("react");
    const { render, fireEvent } = await import("@testing-library/react");
    const { useDialog } = await import("@/lib/use-dialog");
    function D() {
      const ref = useDialog<HTMLDivElement>(true, () => {});
      return React.createElement("div", { ref, tabIndex: -1, "data-testid": "d" },
        React.createElement("button", null, "first"), React.createElement("button", null, "last"));
    }
    const { getByTestId, getByText } = render(React.createElement(D));
    const d = getByTestId("d");
    d.focus();
    expect(fireEvent.keyDown(document, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(getByText("last"));
    d.focus();
    expect(fireEvent.keyDown(document, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(getByText("first"));
  });
});

describe("NEW-07 / NEW-08: chunker metadata", () => {
  it("does not invent a page number for prose chunks", async () => {
    const { chunkProseText } = await import("@/lib/chunking/chunker");
    expect(chunkProseText("some words here")[0].pageNumber).toBeUndefined();
    expect(chunkProseText("some words here", 3)[0].pageNumber).toBe(3);
  });

  it("produces no chunks for whitespace-only source files", () => {
    expect(chunkSourceCode("  \n\t\n", "empty.py", "python")).toEqual([]);
  });
});
