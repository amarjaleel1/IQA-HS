/**
 * ApiClient regression tests against an in-memory fake of the Supabase JS client.
 * Covers audit findings API-02, API-03, API-04, API-05, FE-02, the storage/DB delete
 * ordering issue and the compiler-filter fallback (see AUDIT_REMEDIATION.md).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  filters: Array<[string, unknown]>;
  order?: [string, unknown];
  limit?: number;
};

const state = vi.hoisted(() => ({
  calls: [] as Array<unknown>,
  log: [] as string[],
  rpc: [] as Array<Record<string, unknown>>,
  rpcResults: [] as Array<{ data: unknown; error: unknown }>,
  respond: (() => ({ data: null, error: null })) as (call: unknown) => unknown,
  storageUploads: [] as string[],
  storageRemoveError: null as null | { message: string },
}));

function makeFakeSupabase() {
  const from = (table: string) => {
    const call: Call = { table, op: "select", filters: [] };
    const builder = {
      select: () => builder,
      insert: (payload: unknown) => ((call.op = "insert"), (call.payload = payload), builder),
      update: (payload: unknown) => ((call.op = "update"), (call.payload = payload), builder),
      delete: () => ((call.op = "delete"), builder),
      eq: (k: string, v: unknown) => (call.filters.push([k, v]), builder),
      order: (k: string, v: unknown) => ((call.order = [k, v]), builder),
      limit: (n: number) => ((call.limit = n), builder),
      single: () => builder,
      then: (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => {
        state.calls.push(call);
        state.log.push(`db:${call.op}:${table}`);
        return Promise.resolve(state.respond(call)).then(resolve, reject);
      },
    };
    return builder;
  };
  return {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "user-1" } } } }),
      getUser: async () => ({ data: { user: { id: "user-1" } } }),
      signInAnonymously: async () => ({ data: { user: { id: "user-1" } }, error: null }),
    },
    from,
    rpc: async (_name: string, args: Record<string, unknown>) => {
      state.rpc.push(args);
      return state.rpcResults.shift() ?? { data: [], error: null };
    },
    storage: {
      from: () => ({
        upload: async (path: string) => {
          state.storageUploads.push(path);
          state.log.push("storage:upload");
          return { error: null };
        },
        remove: async () => {
          state.log.push("storage:remove");
          return { error: state.storageRemoveError };
        },
      }),
    },
  };
}

vi.mock("@/lib/supabase/client", () => {
  const client = makeFakeSupabase();
  return { getSupabaseClient: () => client, isSupabaseConfigured: () => true };
});
vi.mock("@/lib/embeddings/web-embedder", () => ({
  embedText: vi.fn(async () => new Array(384).fill(0.01)),
  embedBatch: vi.fn(async (texts: string[]) => texts.map(() => new Array(384).fill(0.01))),
}));

import { ApiClient, ApiError, QueryCompileError, buildStoragePath, mapDocumentStatus } from "@/lib/api-client";

const row = (over: Record<string, unknown> = {}) => ({
  chunk_id: "1",
  document_id: "d1",
  file_name: "a.py",
  storage_path: "user-1/1_a.py",
  file_type: "PY",
  source_kind: "code",
  chunk_text: "def parse_csv(): ...",
  lexical_rank: 1,
  vector_rank: 2,
  rrf_score: 0.0325,
  ...over,
});

beforeEach(() => {
  state.calls.length = 0;
  state.log.length = 0;
  state.rpc.length = 0;
  state.rpcResults.length = 0;
  state.storageUploads.length = 0;
  state.storageRemoveError = null;
  state.respond = () => ({ data: null, error: null });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("API-02: compiler content_kind reaches the RPC", () => {
  it("uses the compiler-derived kind when the UI kind is unset", async () => {
    state.rpcResults.push({ data: [row({ source_kind: "document", file_type: "TXT" })], error: null });
    await new ApiClient().search("find notes about indexing");
    expect(state.rpc[0].filter_kind).toBe("document");
  });

  it("passes an explicit UI kind to the RPC", async () => {
    state.rpcResults.push({ data: [row()], error: null });
    await new ApiClient().search("indexing", { kind: "code" });
    expect(state.rpc[0].filter_kind).toBe("code");
  });

  it("rejects a UI kind that contradicts the query instead of silently overriding it", async () => {
    const err = await new ApiClient().search("find notes about indexing", { kind: "code" }).catch((e) => e);
    expect(err).toBeInstanceOf(QueryCompileError);
    expect(err.compilation.diagnostics[0].code).toBe("S004");
    expect(state.rpc).toHaveLength(0);
  });

  it("treats kind 'all' as unset; kind=code is implied by symbol=function", async () => {
    state.rpcResults.push({ data: [row()], error: null });
    await new ApiClient().search("find functions that parse csv", { kind: "all" });
    expect(state.rpc[0]).toMatchObject({ filter_kind: null, filter_symbol: "function" });
  });

  it("sends the UI type filter and page offset server-side (FE-07)", async () => {
    state.rpcResults.push({ data: [row()], error: null });
    await new ApiClient().search("csv", { type: "PY", page: 2, limit: 10 });
    expect(state.rpc[0]).toMatchObject({ filter_type: "PY", match_offset: 20, match_limit: 10 });
  });
});

describe("compiler-filter fallback", () => {
  it("retries without compiler filters using the compiled lexical query, keeping an explicit kind", async () => {
    state.rpcResults.push({ data: [], error: null }, { data: [row()], error: null });
    const res = await new ApiClient().search("Find Python functions that process CSV files", { kind: "code" });
    expect(state.rpc).toHaveLength(2);
    expect(state.rpc[0]).toMatchObject({ filter_language: "python", filter_symbol: "function" });
    // The explicit UI kind survives relaxation even though the optimiser folded it into symbol.
    expect(state.rpc[1]).toMatchObject({ filter_language: null, filter_symbol: null, filter_kind: "code" });
    // Raw sentence used to be sent here; websearch_to_tsquery ANDs every word of it.
    expect(state.rpc[1].query_text).toBe("process csv files");
    expect(res.results).toHaveLength(1);
    expect(res.relaxedFilters.map((f) => f.field).sort()).toEqual(["language", "symbol"]);
  });

  it("drops a compiler-derived kind in the fallback", async () => {
    state.rpcResults.push({ data: [], error: null }, { data: [row()], error: null });
    await new ApiClient().search("find notes about parsers");
    expect(state.rpc[0].filter_kind).toBe("document");
    expect(state.rpc[1].filter_kind).toBeNull();
  });

  it("does not retry when nothing was filtered by the compiler", async () => {
    state.rpcResults.push({ data: [], error: null });
    await new ApiClient().search("csv parser");
    expect(state.rpc).toHaveLength(1);
  });
});

describe("API-03: history persistence is non-fatal", () => {
  it("returns results even when the search_history insert fails", async () => {
    state.rpcResults.push({ data: [row()], error: null });
    state.respond = (c) =>
      (c as Call).table === "search_history" ? { data: null, error: { message: "quota exceeded" } } : { data: null, error: null };
    const res = await new ApiClient().search("csv parser");
    expect(res.results).toHaveLength(1);
    expect(console.warn).toHaveBeenCalled();
  });

  it("still surfaces RPC errors", async () => {
    state.rpcResults.push({ data: null, error: { message: "boom" } });
    await expect(new ApiClient().search("csv parser")).rejects.toThrow(/Search query execution failed: boom/);
  });
});

describe("API-04: real document status", () => {
  it("maps documents.status values", () => {
    expect(mapDocumentStatus("indexed")).toBe("Indexed");
    expect(mapDocumentStatus("processing")).toBe("Processing");
    expect(mapDocumentStatus("uploaded")).toBe("Processing");
    expect(mapDocumentStatus("failed")).toBe("Error");
    expect(mapDocumentStatus(null)).toBe("Processing");
  });

  it("listFiles no longer hard-codes Indexed", async () => {
    state.respond = () => ({
      data: [
        { id: "1", file_name: "a.txt", storage_path: "u/a", file_type: "TXT", content_kind: "document", file_size: 3, chunk_count: 1, status: "indexed", created_at: "2026-01-01" },
        { id: "2", file_name: "b.txt", storage_path: "u/b", file_type: "TXT", content_kind: "document", file_size: 3, chunk_count: 0, status: "processing", created_at: "2026-01-01" },
        { id: "3", file_name: "c.txt", storage_path: "u/c", file_type: "TXT", content_kind: "document", file_size: 3, chunk_count: 0, status: "failed", created_at: "2026-01-01" },
      ],
      error: null,
    });
    const files = await new ApiClient().listFiles();
    expect(files.map((f) => f.status)).toEqual(["Indexed", "Processing", "Error"]);
  });
});

describe("API-05: upload validation and storage keys", () => {
  it("sanitizes file names so the key stays inside the user's folder", () => {
    expect(buildStoragePath("u1", "../../etc/passwd", 5)).toBe("u1/5_passwd");
    expect(buildStoragePath("u1", "my notes (v2).txt", 5)).toBe("u1/5_my_notes_v2_.txt");
    expect(buildStoragePath("u1", "C:\\docs\\a b.py", 5)).toBe("u1/5_a_b.py");
    expect(buildStoragePath("u1", "...", 5)).toBe("u1/5_file");
    expect(buildStoragePath("u1", "résumé.pdf", 5)).toBe("u1/5_r_sum_.pdf");
    expect(buildStoragePath("u1", "x".repeat(300) + ".py", 5).length).toBeLessThanOrEqual("u1/5_".length + 120);
    expect(buildStoragePath("u1", "x".repeat(300) + ".py", 5).endsWith(".py")).toBe(true);
    for (const name of ["a/b/c.txt", "..\\x.txt", "\u0000evil.txt"]) {
      const key = buildStoragePath("u1", name, 5);
      expect(key.split("/")).toHaveLength(2);
    }
  });

  it("rejects unsupported files inside uploadFiles itself (not only in the UI)", async () => {
    const err = await new ApiClient()
      .uploadFiles([new File(["MZ"], "tool.exe")])
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toMatch(/unsupported file type/);
    expect(state.storageUploads).toHaveLength(0);
  });

  it("uploads with a sanitized key", async () => {
    vi.doMock("@/lib/extractors/client-extractors", () => ({
      extractFileInBrowser: async () => ({
        fileType: "TXT",
        contentKind: "document",
        chunks: [{ chunkText: "hello world", sourceKind: "document", identifiers: [] }],
      }),
    }));
    state.respond = (c) => ((c as Call).op === "insert" && (c as Call).table === "documents" ? { data: { id: "doc-1" }, error: null } : { data: null, error: null });
    await new ApiClient().uploadFiles([new File(["hello world"], "../x/My File.txt")]);
    expect(state.storageUploads).toHaveLength(1);
    expect(state.storageUploads[0]).toMatch(/^user-1\/\d+_My_File\.txt$/);
    vi.doUnmock("@/lib/extractors/client-extractors");
  });

  it("accepts TypeScript files the extractor supports", async () => {
    const { validateUploads } = await import("@/lib/upload-validation");
    const ts = new File(["export const a = 1"], "a.ts");
    const tsx = new File(["export const A = () => null"], "A.tsx");
    expect(validateUploads([ts, tsx]).valid).toHaveLength(2);
  });
});

describe("deleteFile ordering", () => {
  it("deletes the database row before the Storage object", async () => {
    state.respond = (c) => ((c as Call).op === "select" ? { data: { storage_path: "user-1/1_a.txt" }, error: null } : { data: null, error: null });
    const res = await new ApiClient().deleteFile("doc-1");
    expect(state.log).toEqual(["db:select:documents", "db:delete:documents", "storage:remove"]);
    expect(res.status).toBe("success");
  });

  it("leaves Storage untouched when the row delete fails", async () => {
    state.respond = (c) =>
      (c as Call).op === "select"
        ? { data: { storage_path: "user-1/1_a.txt" }, error: null }
        : { data: null, error: { message: "denied" } };
    await expect(new ApiClient().deleteFile("doc-1")).rejects.toThrow(/Failed to delete document: denied/);
    expect(state.log).not.toContain("storage:remove");
  });

  it("reports (without failing) a Storage cleanup error after the row is gone", async () => {
    state.respond = (c) => ((c as Call).op === "select" ? { data: { storage_path: "p" }, error: null } : { data: null, error: null });
    state.storageRemoveError = { message: "network" };
    const res = await new ApiClient().deleteFile("doc-1");
    expect(res.status).toBe("storage_cleanup_failed");
  });
});

describe("FE-02: library preview text is fetched on demand", () => {
  it("returns the first chunks of the document in order", async () => {
    state.respond = () => ({ data: [{ chunk_text: "first" }, { chunk_text: "second" }], error: null });
    const text = await new ApiClient().getFilePreview("doc-1");
    const call = state.calls[0] as Call;
    expect(call.table).toBe("document_chunks");
    expect(call.filters).toEqual([["document_id", "doc-1"]]);
    expect(call.order).toEqual(["chunk_index", { ascending: true }]);
    expect(call.limit).toBe(3);
    expect(text).toContain("first");
    expect(text).toContain("second");
  });

  it("raises an ApiError on failure", async () => {
    state.respond = () => ({ data: null, error: { message: "nope" } });
    await expect(new ApiClient().getFilePreview("doc-1")).rejects.toThrow(/Failed to load preview: nope/);
  });
});

describe("FE-08: result tags", () => {
  it("de-duplicates tags (they are used as React keys)", async () => {
    state.rpcResults.push({
      data: [row({ language: "python", symbol_kind: "function", identifiers: ["python", "function", "parse"] })],
      error: null,
    });
    const res = await new ApiClient().search("csv parser");
    expect(res.results[0].tags).toEqual(["python", "function", "parse"]);
  });
});

describe("chunk insert batching", () => {
  it("splits large documents into bounded insert requests", async () => {
    const { CHUNK_INSERT_BATCH_SIZE } = await import("@/lib/api-client");
    const n = CHUNK_INSERT_BATCH_SIZE * 2 + 5;
    vi.doMock("@/lib/extractors/client-extractors", () => ({
      extractFileInBrowser: async () => ({
        fileType: "TXT",
        contentKind: "document",
        chunks: Array.from({ length: n }, (_, i) => ({ chunkText: `chunk ${i}`, sourceKind: "document", identifiers: [] })),
      }),
    }));
    state.respond = (c) => ((c as Call).op === "insert" && (c as Call).table === "documents" ? { data: { id: "doc-1" }, error: null } : { data: null, error: null });
    await new ApiClient().uploadFiles([new File(["x"], "big.txt")]);
    const inserts = (state.calls as Call[]).filter((c) => c.table === "document_chunks" && c.op === "insert");
    expect(inserts.map((c) => (c.payload as unknown[]).length)).toEqual([CHUNK_INSERT_BATCH_SIZE, CHUNK_INSERT_BATCH_SIZE, 5]);
    expect((inserts[2].payload as Array<{ chunk_index: number }>)[4].chunk_index).toBe(n - 1);
    vi.doUnmock("@/lib/extractors/client-extractors");
  });

  it("rolls back the document when a later batch fails", async () => {
    vi.doMock("@/lib/extractors/client-extractors", () => ({
      extractFileInBrowser: async () => ({
        fileType: "TXT",
        contentKind: "document",
        chunks: Array.from({ length: 150 }, (_, i) => ({ chunkText: `chunk ${i}`, sourceKind: "document", identifiers: [] })),
      }),
    }));
    let chunkInserts = 0;
    state.respond = (c) => {
      const call = c as Call;
      if (call.op === "insert" && call.table === "documents") return { data: { id: "doc-1" }, error: null };
      if (call.op === "insert" && call.table === "document_chunks") {
        chunkInserts += 1;
        return chunkInserts === 2 ? { data: null, error: { message: "payload too large" } } : { data: null, error: null };
      }
      return { data: null, error: null };
    };
    await expect(new ApiClient().uploadFiles([new File(["x"], "big.txt")])).rejects.toThrow(/payload too large/);
    expect(state.log).toEqual(expect.arrayContaining(["db:delete:document_chunks", "db:delete:documents", "storage:remove"]));
    vi.doUnmock("@/lib/extractors/client-extractors");
  });
});

describe("analytics aggregation", () => {
  it("uses the get_usage_analytics RPC instead of downloading rows", async () => {
    state.rpcResults.push({
      data: { total_documents: 2, total_code_files: 1, total_chunks: 9, total_searches: 4, avg_latency_ms: 12.345, mode_breakdown: { lexical: 4 } },
      error: null,
    });
    const m = await new ApiClient().getAnalytics();
    expect(m).toMatchObject({ totalDocuments: 2, totalCodeFiles: 1, totalChunks: 9, totalSearches: 4, avgLatencyMs: 12.3 });
    expect(m.modeBreakdown).toEqual({ hybrid: 0, semantic: 0, lexical: 4 });
    expect(state.calls).toHaveLength(0);
  });

  it("falls back to client aggregation when the RPC is missing", async () => {
    state.rpcResults.push({ data: null, error: { message: "function get_usage_analytics() does not exist" } });
    state.respond = (c) => {
      const call = c as Call;
      if (call.table === "documents") return { data: [{ content_kind: "document" }], error: null };
      if (call.table === "search_history") return { data: [{ latency_ms: 10, mode: "hybrid" }], error: null };
      return { data: null, error: null, count: 3 };
    };
    const m = await new ApiClient().getAnalytics();
    expect(m).toMatchObject({ totalDocuments: 1, totalChunks: 3, totalSearches: 1, avgLatencyMs: 10 });
  });
});

describe("duplicate and changed documents", () => {
  const extractorMock = () =>
    vi.doMock("@/lib/extractors/client-extractors", () => ({
      extractFileInBrowser: async () => ({
        fileType: "TXT",
        contentKind: "document",
        chunks: [{ chunkText: "hello world", sourceKind: "document", identifiers: [] }],
      }),
    }));
  const hashOf = async (text: string) => {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
  };

  it("skips a file whose identical content is already indexed", async () => {
    extractorMock();
    const hash = await hashOf("hello world");
    state.respond = (c) =>
      (c as Call).op === "select" && (c as Call).table === "documents"
        ? { data: [{ id: "old", storage_path: "u/old.txt", content_hash: hash }], error: null }
        : { data: null, error: null };
    const res = await new ApiClient().uploadFiles([new File(["hello world"], "notes.txt")]);
    expect(res.uploaded).toEqual([{ id: "old", name: "notes.txt", chunks: 0, outcome: "unchanged" }]);
    expect(state.storageUploads).toHaveLength(0);
    vi.doUnmock("@/lib/extractors/client-extractors");
  });

  it("replaces an older version with different content after the new one is indexed", async () => {
    extractorMock();
    state.respond = (c) => {
      const call = c as Call;
      if (call.op === "select" && call.table === "documents") return { data: [{ id: "old", storage_path: "u/old.txt", content_hash: "stale" }], error: null };
      if (call.op === "insert" && call.table === "documents") return { data: { id: "new" }, error: null };
      return { data: null, error: null };
    };
    const res = await new ApiClient().uploadFiles([new File(["hello world"], "notes.txt")]);
    expect(res.uploaded[0]).toMatchObject({ id: "new", outcome: "replaced" });
    const insert = (state.calls as Call[]).find((c) => c.op === "insert" && c.table === "documents")!;
    expect((insert.payload as { content_hash: string }).content_hash).toBe(await hashOf("hello world"));
    const deletes = (state.calls as Call[]).filter((c) => c.op === "delete" && c.table === "documents");
    expect(deletes.map((d) => d.filters)).toEqual([[["id", "old"]]]);
    // The old row is removed only after the new document was marked indexed.
    expect(state.log.indexOf("db:update:documents")).toBeLessThan(state.log.lastIndexOf("db:delete:documents"));
    vi.doUnmock("@/lib/extractors/client-extractors");
  });
});
