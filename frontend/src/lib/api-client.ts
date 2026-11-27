import type { User } from "@supabase/supabase-js";
import type {
  IndexedFile,
  SearchHistoryEntry,
  SearchMode,
  SearchResult,
  SystemMetrics,
  SourceKind,
  SourceType,
} from "@/types/search";
import { getSupabaseClient, isSupabaseConfigured } from "./supabase/client";
import {
  compile,
  formatDiagnostic,
  relaxInferredFilters,
  type Compilation,
  type CompileOptions,
  type ResolvedFilter,
} from "./compiler";
import { validateUploads } from "./upload-validation";

let anonymousSignInPromise: Promise<User> | null = null;

/** Rows per document_chunks insert request. */
export const CHUNK_INSERT_BATCH_SIZE = 100;


export type HealthResponse = {
  status: string;
  database: string;
  chunk_count: number;
  embedding_model: string;
  fts_engine?: string;
  vector_engine?: string;
};

export type SearchOptions = {
  mode?: SearchMode;
  /** Server-side filters chosen in the UI ("all"/"ALL" = no filter). */
  kind?: string;
  type?: string;
  /** Page size; a `limit N` in the query overrides it. */
  limit?: number;
  /** Zero-based page index. */
  page?: number;
};

export type SearchResponse = {
  results: SearchResult[];
  latencyMs: number;
  compilation: Compilation;
  /** Number of distinct candidate chunks matched by either retriever (all pages). */
  totalHits: number;
  page: number;
  pageSize: number;
  /** Keyword-inferred constraints dropped because they matched nothing. */
  relaxedFilters: ResolvedFilter[];
};

export type AnalyticsResponse = SystemMetrics & {
  modeBreakdown?: Record<string, number>;
};

export class ApiError extends Error {
  readonly status: number | null;
  readonly network: boolean;

  constructor(message: string, status: number | null = null, network = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.network = network;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function mapSourceType(fileType: string): SourceType {
  const upper = fileType.toUpperCase();
  if (["PDF", "DOCX", "TXT", "PY", "JS", "JAVA"].includes(upper)) {
    return upper as SourceType;
  }
  if (["TS", "TSX", "JSX"].includes(upper)) return "JS";
  return "TXT";
}

interface SupabaseChunkRow {
  chunk_id: string;
  document_id: string;
  file_name: string;
  storage_path: string;
  file_type: string;
  source_kind: SourceKind;
  chunk_text: string;
  page_number?: number | null;
  line_start?: number | null;
  line_end?: number | null;
  symbol_name?: string | null;
  symbol_kind?: string | null;
  language?: string | null;
  identifiers?: string[] | null;
  lexical_rank?: number | null;
  vector_rank?: number | null;
  rrf_score: number;
  lexical_score?: number | null;
  vector_similarity?: number | null;
  candidate_count?: number | string | null;
}

/** Thrown when the query does not compile; carries the diagnostics for the UI. */
export class QueryCompileError extends ApiError {
  readonly compilation: Compilation;
  constructor(compilation: Compilation) {
    const first = compilation.diagnostics.find((d) => d.severity === "error");
    super(first ? formatDiagnostic(first) : "The query could not be compiled.", 400);
    this.name = "QueryCompileError";
    this.compilation = compilation;
  }
}

/** Maps one RPC row; every explanation number comes from the database response. */
export function toSearchResult(row: SupabaseChunkRow, k: number, position: number): SearchResult {
  const title = row.symbol_name || row.file_name;
  const location =
    row.source_kind === "code" && row.line_start && row.line_end
      ? `Lines ${row.line_start}–${row.line_end}${row.symbol_name ? ` · ${row.symbol_kind || "symbol"} ${row.symbol_name}` : ""}`
      : row.page_number
      ? `Page ${row.page_number}`
      : "Section";

  const tagList: string[] = [];
  if (row.language) tagList.push(row.language);
  if (row.symbol_kind) tagList.push(row.symbol_kind);
  if (row.identifiers && row.identifiers.length > 0) tagList.push(...row.identifiers.slice(0, 3));
  const tags = Array.from(new Set(tagList)); // rendered with the tag as React key

  const lexicalRank = row.lexical_rank ?? undefined;
  const semanticRank = row.vector_rank ?? undefined;
  let matchType: "hybrid" | "semantic" | "lexical" = "hybrid";
  if (lexicalRank && !semanticRank) matchType = "lexical";
  else if (!lexicalRank && semanticRank) matchType = "semantic";

  const description =
    lexicalRank && semanticRank
      ? `Keyword rank #${lexicalRank} · Vector rank #${semanticRank}`
      : lexicalRank
      ? `Keyword rank #${lexicalRank}`
      : `Vector rank #${semanticRank}`;

  return {
    id: `chunk-${row.chunk_id}`,
    documentId: row.document_id,
    title,
    path: row.storage_path || row.file_name,
    fileName: row.file_name,
    kind: row.source_kind || "document",
    type: mapSourceType(row.file_type),
    description,
    preview: row.chunk_text,
    location,
    language: row.language ?? undefined,
    symbol: row.symbol_name ?? undefined,
    score: row.rrf_score,
    lexicalRank,
    semanticRank,
    matchType,
    updated: "Indexed",
    tags,
    explain: {
      position,
      k,
      lexicalRank: lexicalRank ?? null,
      vectorRank: semanticRank ?? null,
      lexicalScore: row.lexical_score ?? null,
      vectorSimilarity: row.vector_similarity ?? null,
      lexicalContribution: lexicalRank ? 1 / (k + lexicalRank) : 0,
      vectorContribution: semanticRank ? 1 / (k + semanticRank) : 0,
      rrfScore: row.rrf_score,
    },
  };
}

export type UploadOutcome = {
  id: string;
  name: string;
  chunks: number;
  /** indexed: new file · replaced: same name, new content · unchanged: identical copy already indexed */
  outcome: "indexed" | "replaced" | "unchanged";
};

async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Maps documents.status ('uploaded' | 'processing' | 'indexed' | 'failed') to the UI label. */
export function mapDocumentStatus(status: string | null | undefined): IndexedFile["status"] {
  switch ((status || "").toLowerCase()) {
    case "indexed":
      return "Indexed";
    case "failed":
    case "error":
      return "Error";
    default:
      return "Processing";
  }
}

/**
 * Builds a Storage object key that cannot escape the caller's `<user id>/` folder (which the
 * Storage RLS policies key on) and contains only URL/key-safe characters.
 */
export function buildStoragePath(userId: string, fileName: string, now: number = Date.now()): string {
  const base = fileName.split(/[\\/]/).pop() || "";
  const safe = base
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+/, "")
    .slice(-120);
  return `${userId}/${now}_${safe || "file"}`;
}

export class ApiClient {
  private async request<T>(): Promise<T> {
    throw new ApiError(
      "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in your Vercel project.",
      null,
      true
    );
  }

  private async ensureUserSession(supabase: NonNullable<ReturnType<typeof getSupabaseClient>>) {
    const { data: sessionData } = await supabase.auth.getSession();
    if (sessionData?.session?.user) return sessionData.session.user;

    const { data: current } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
    if (current?.user) return current.user;

    if (!anonymousSignInPromise) {
      anonymousSignInPromise = (async () => {
        const { data, error } = await supabase.auth.signInAnonymously();
        if (error || !data?.user) {
          throw new ApiError(
            `Anonymous sign-in is required for this app. Enable Anonymous Sign-Ins in Supabase Authentication settings (Authentication > Providers > Anonymous). ${error?.message || ""}`.trim(),
            401
          );
        }
        return data.user;
      })().finally(() => {
        anonymousSignInPromise = null;
      });
    }
    return anonymousSignInPromise;
  }

  async checkHealth(): Promise<HealthResponse> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new ApiError("Supabase client failed to initialize", null, true);
      }

      await this.ensureUserSession(supabase);
      const { count, error } = await supabase
        .from("document_chunks")
        .select("id", { count: "exact", head: true });

      if (error) {
        throw new ApiError(`Supabase connection error: ${error.message}`, 500, true);
      }

      return {
        status: "healthy",
        database: "Supabase PostgreSQL 15+ (pgvector)",
        chunk_count: count ?? 0,
        embedding_model: "Xenova/all-MiniLM-L6-v2 (Client ONNX 384-D)",
        fts_engine: "PostgreSQL full-text search (GIN)",
        vector_engine: "pgvector HNSW (cosine distance)",
      };
    }

    return this.request<HealthResponse>();
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
    // 1. Compile. Syntax/semantic errors never reach the database.
    const pageSize = options.limit ?? 10;
    const page = Math.max(0, options.page ?? 0);
    const compileOptions: CompileOptions = {
      uiFilters: { kind: options.kind ?? null, type: options.type ?? null },
      mode: options.mode ?? "hybrid",
      pageSize,
      offset: page * pageSize,
    };
    let compilation = compile(query, compileOptions);
    if (!compilation.ok) throw new QueryCompileError(compilation);

    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new ApiError("Supabase client not initialized", null, true);
      }

      const user = await this.ensureUserSession(supabase);
      const t0 = performance.now();
      const { embedText } = await import("./embeddings/web-embedder");

      const execute = async (c: Compilation) => {
        const out = c.output!;
        const embedding = out.embeddingText ? await embedText(out.embeddingText) : null;
        // 2. Execute exactly the code-generated RPC arguments (bound parameters, no SQL text).
        return supabase.rpc(out.rpc, { ...out.args, query_embedding: embedding });
      };

      const first = await execute(compilation);
      const { error } = first;
      let data = first.data;
      if (error) {
        const hint = /hybrid_search_rrf|function/i.test(error.message)
          ? " Apply supabase/migrations/20261126_search_v2.sql to this project."
          : "";
        throw new ApiError(`Search query execution failed: ${error.message}.${hint}`, 500);
      }

      // 3. Relaxation: constraints the compiler *inferred* from words ("python functions")
      // are dropped once when they match nothing. Explicit field:value and UI filters are
      // never relaxed. The response says which constraints were relaxed.
      let relaxedFilters: ResolvedFilter[] = [];
      const inferred = compilation.optimizedIr!.filters.filter((f) => f.origin === "keyword");
      if ((!data || (data as unknown[]).length === 0) && page === 0 && inferred.length > 0) {
        const relaxed = relaxInferredFilters(compilation, compileOptions);
        if (relaxed) {
          const retry = await execute(relaxed);
          if (!retry.error && retry.data && (retry.data as unknown[]).length > 0) {
            data = retry.data;
            relaxedFilters = inferred;
            compilation = relaxed;
          }
        }
      }

      const rows = (data || []) as SupabaseChunkRow[];
      const latencyMs = +(performance.now() - t0).toFixed(1);
      const k = compilation.optimizedIr!.fusion.k;
      const offset = compilation.output!.args.match_offset;
      const results = rows.map((row, i) => toSearchResult(row, k, offset + i + 1));

      // Search history is secondary: a failed insert must not discard results.
      if (user.id) {
        try {
          const { error: historyError } = await supabase.from("search_history").insert({
            user_id: user.id,
            query_text: query,
            mode: compileOptions.mode,
            match_count: rows.length > 0 ? Number(rows[0].candidate_count ?? rows.length) : 0,
            latency_ms: latencyMs,
            filters: Object.fromEntries(compilation.optimizedIr!.filters.map((f) => [f.field, f.value])),
          });
          if (historyError) {
            console.warn(`Search history could not be saved: ${historyError.message}`);
          }
        } catch (historyErr) {
          console.warn("Search history could not be saved:", historyErr);
        }
      }

      return {
        results,
        latencyMs,
        compilation,
        totalHits: rows.length > 0 ? Number(rows[0].candidate_count ?? rows.length) : 0,
        page,
        pageSize: compilation.output!.args.match_limit,
        relaxedFilters,
      };
    }

    return this.request<SearchResponse>();
  }

  explain(query: string, options: CompileOptions = {}): Promise<Compilation> {
    // The TypeScript compiler runs locally; no API server is required.
    return Promise.resolve(compile(query, options));
  }

  async listFiles(): Promise<IndexedFile[]> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) throw new ApiError("Supabase client failed to initialize", null, true);

      interface DocumentRow {
        id: string;
        file_name: string;
        storage_path: string;
        file_type: string;
        content_kind: SourceKind;
        file_size: number;
        chunk_count: number;
        status: string;
        created_at: string;
      }

      await this.ensureUserSession(supabase);
      const { data, error } = await supabase
        .from("documents")
        .select("id, file_name, storage_path, file_type, content_kind, file_size, chunk_count, status, created_at")
        .order("created_at", { ascending: false });

      if (error) throw new ApiError(`Failed to list indexed files: ${error.message}`);
      if (!data) return [];

      return (data as DocumentRow[]).map((d) => ({
        id: d.id,
        name: d.file_name,
        path: d.storage_path,
        kind: d.content_kind || "document",
        type: mapSourceType(d.file_type),
        size: formatBytes(d.file_size || 0),
        rawSize: d.file_size || 0,
        chunks: d.chunk_count || 0,
        status: mapDocumentStatus(d.status),
        updated: new Date(d.created_at).toLocaleDateString(),
      }));
    }

    return this.request<IndexedFile[]>();
  }

  async uploadFiles(files: File[]): Promise<{ uploaded: UploadOutcome[]; totalFilesIndexed: number }> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new ApiError("Supabase client not initialized", null, true);
      }

      // Enforce the same rules as the UI pre-check for every caller (drag-and-drop, palette, …).
      const { rejected } = validateUploads(files);
      if (rejected.length > 0) {
        throw new ApiError(
          `Upload rejected: ${rejected.map((r) => `${r.name} (${r.reason})`).join(", ")}`
        );
      }

      const user = await this.ensureUserSession(supabase);

      const { extractFileInBrowser } = await import("./extractors/client-extractors");
      const { embedBatch } = await import("./embeddings/web-embedder");

      const uploadedResults: UploadOutcome[] = [];

      for (const file of files) {
        // 0. Duplicate / changed-document detection by content hash.
        const contentHash = await sha256Hex(file);
        const { data: existing, error: existingError } = await supabase
          .from("documents")
          .select("id, storage_path, content_hash")
          .eq("file_name", file.name);
        if (existingError) throw new ApiError(`Could not check for existing copies: ${existingError.message}`);
        const previous = (existing || []) as Array<{ id: string; storage_path: string; content_hash: string | null }>;
        const same = previous.find((d) => d.content_hash === contentHash);
        if (same) {
          uploadedResults.push({ id: same.id, name: file.name, chunks: 0, outcome: "unchanged" });
          continue;
        }

        // 1. Extract file in browser
        const extracted = await extractFileInBrowser(file);
        if (!extracted.chunks || extracted.chunks.length === 0) {
          throw new ApiError(
            `No searchable text or code chunks could be extracted from "${file.name}". Please ensure the file is not empty or password-protected.`
          );
        }

        // 2. Upload file to Supabase Storage
        const storagePath = buildStoragePath(user.id, file.name);
        const { error: storageError } = await supabase.storage
          .from("documents")
          .upload(storagePath, file, { upsert: false });

        if (storageError) {
          throw new ApiError(`Storage upload failed: ${storageError.message}`);
        }

        // 3. Insert document record
        const { data: docRecord, error: docError } = await supabase
          .from("documents")
          .insert({
            user_id: user.id,
            file_name: file.name,
            storage_path: storagePath,
            file_type: extracted.fileType,
            file_size: file.size,
            chunk_count: extracted.chunks.length,
            content_kind: extracted.contentKind,
            content_hash: contentHash,
            status: "processing",
          })
          .select("id")
          .single();

        if (docError || !docRecord) {
          try {
            await supabase.storage.from("documents").remove([storagePath]);
          } catch {
            /* ignore cleanup error */
          }
          throw new ApiError(`Document database record creation failed: ${docError?.message}`);
        }

        try {
          // 4. Compute embeddings for chunks
          const chunkTexts = extracted.chunks.map((c) => c.chunkText);
          const embeddings = await embedBatch(chunkTexts);

          // 5. Bulk insert document chunks
          const chunkRows = extracted.chunks.map((chunk, idx) => ({
            document_id: docRecord.id,
            user_id: user.id,
            chunk_index: idx,
            chunk_text: chunk.chunkText,
            file_path: storagePath,
            source_kind: chunk.sourceKind,
            page_number: chunk.pageNumber ?? null,
            line_start: chunk.lineStart ?? null,
            line_end: chunk.lineEnd ?? null,
            symbol_name: chunk.symbolName ?? null,
            symbol_kind: chunk.symbolKind ?? null,
            language: chunk.language ?? null,
            identifiers: chunk.identifiers ?? [],
            embedding: embeddings[idx],
          }));

          // Insert in bounded batches: each row carries a 384-D vector, so one request for a
          // large document can exceed request-size limits. A failed batch triggers the
          // cleanup below, which removes every chunk of this document.
          for (let start = 0; start < chunkRows.length; start += CHUNK_INSERT_BATCH_SIZE) {
            const { error: chunkError } = await supabase
              .from("document_chunks")
              .insert(chunkRows.slice(start, start + CHUNK_INSERT_BATCH_SIZE));

            if (chunkError) {
              throw new ApiError(`Chunk insertion failed: ${chunkError.message}`);
            }
          }

          const { error: statusError } = await supabase
            .from("documents")
            .update({ status: "indexed", chunk_count: chunkRows.length })
            .eq("id", docRecord.id)
            .eq("user_id", user.id);

          if (statusError) {
            throw new ApiError(`Indexed chunks but could not update document status: ${statusError.message}`);
          }

          // A changed file replaces its earlier version once the new one is fully indexed.
          for (const old of previous) {
            const { error: oldError } = await supabase.from("documents").delete().eq("id", old.id);
            if (!oldError) await supabase.storage.from("documents").remove([old.storage_path]);
          }
          uploadedResults.push({
            id: docRecord.id,
            name: file.name,
            chunks: chunkRows.length,
            outcome: previous.length > 0 ? "replaced" : "indexed",
          });
        } catch (uploadErr) {
          // Clean up partial chunks and document record on failure
          try {
            await supabase.from("document_chunks").delete().eq("document_id", docRecord.id);
          } catch {
            /* ignore cleanup error */
          }
          try {
            await supabase.from("documents").delete().eq("id", docRecord.id);
          } catch {
            /* ignore cleanup error */
          }
          try {
            await supabase.storage.from("documents").remove([storagePath]);
          } catch {
            /* ignore cleanup error */
          }
          throw uploadErr;
        }
      }

      return { uploaded: uploadedResults, totalFilesIndexed: uploadedResults.length };
    }

    return this.request();
  }

  /** First indexed chunk(s) of a library document, fetched on demand for the preview modal. */
  async getFilePreview(fileId: string, maxChunks = 3): Promise<string> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) throw new ApiError("Supabase client failed to initialize", null, true);

      await this.ensureUserSession(supabase);
      const { data, error } = await supabase
        .from("document_chunks")
        .select("chunk_text, chunk_index")
        .eq("document_id", fileId)
        .order("chunk_index", { ascending: true })
        .limit(maxChunks);
      if (error) throw new ApiError(`Failed to load preview: ${error.message}`);
      const rows = (data || []) as { chunk_text: string }[];
      return rows.map((r) => r.chunk_text).join("\n\n…\n\n");
    }

    return this.request<string>();
  }

  async deleteFile(fileId: string): Promise<{ deleted: string; status: string }> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new ApiError("Supabase client not initialized", null, true);
      }

      await this.ensureUserSession(supabase);
      const { data: document, error: lookupError } = await supabase
        .from("documents").select("storage_path").eq("id", fileId).single();
      if (lookupError) throw new ApiError(`Failed to find document: ${lookupError.message}`);
      // Delete the database row first (chunks cascade). If that fails nothing has changed;
      // removing the Storage object first used to leave a listed document whose file was gone.
      const { error } = await supabase.from("documents").delete().eq("id", fileId);
      if (error) {
        throw new ApiError(`Failed to delete document: ${error.message}`);
      }
      const { error: storageError } = await supabase.storage.from("documents").remove([document.storage_path]);
      if (storageError) {
        // The document is already gone from the index; report the leftover private object.
        console.warn(`Document deleted but stored file cleanup failed: ${storageError.message}`);
        return { deleted: fileId, status: "storage_cleanup_failed" };
      }

      return { deleted: fileId, status: "success" };
    }

    return this.request();
  }

  async getHistory(): Promise<SearchHistoryEntry[]> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) throw new ApiError("Supabase client failed to initialize", null, true);

      interface HistoryRow {
        id: string;
        query_text: string;
        mode: SearchMode;
        match_count: number;
        latency_ms: number;
        filters: Record<string, string>;
        created_at: string;
      }

      await this.ensureUserSession(supabase);
      const { data, error } = await supabase
        .from("search_history")
        .select("id, query_text, mode, match_count, latency_ms, filters, created_at")
        .order("created_at", { ascending: false })
        .limit(50);

      if (error) throw new ApiError(`Failed to fetch search history: ${error.message}`);
      if (!data) return [];

      return (data as HistoryRow[]).map((row) => ({
        id: row.id,
        query: row.query_text,
        timestamp: new Date(row.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        date: new Date(row.created_at).toLocaleDateString(),
        mode: row.mode || "hybrid",
        resultsCount: row.match_count || 0,
        latencyMs: +row.latency_ms.toFixed(1),
        filtersApplied: row.filters,
      }));
    }

    return this.request<SearchHistoryEntry[]>();
  }

  async clearHistory(): Promise<{ cleared: boolean }> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) throw new ApiError("Supabase client failed to initialize", null, true);

      const user = await this.ensureUserSession(supabase);
      if (user) {
        const { error } = await supabase.from("search_history").delete().eq("user_id", user.id);
        if (error) throw new ApiError(`Failed to clear search history: ${error.message}`);
      }
      return { cleared: true };
    }

    return this.request();
  }

  async getAnalytics(): Promise<AnalyticsResponse> {
    if (isSupabaseConfigured()) {
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new ApiError("Supabase not initialized", null, true);
      }

      await this.ensureUserSession(supabase);

      // Preferred: aggregate in the database (get_usage_analytics, RLS-scoped).
      const { data: agg, error: aggError } = await supabase.rpc("get_usage_analytics");
      if (!aggError && agg && typeof agg === "object") {
        const a = agg as {
          total_documents?: number;
          total_code_files?: number;
          total_chunks?: number;
          total_searches?: number;
          avg_latency_ms?: number;
          mode_breakdown?: Record<string, number>;
        };
        return {
          totalDocuments: Number(a.total_documents ?? 0),
          totalCodeFiles: Number(a.total_code_files ?? 0),
          totalChunks: Number(a.total_chunks ?? 0),
          totalSearches: Number(a.total_searches ?? 0),
          avgLatencyMs: +Number(a.avg_latency_ms ?? 0).toFixed(1),
          ftsStatus: "Online",
          faissStatus: "Online",
          embeddingModel: "Xenova/all-MiniLM-L6-v2 (Client ONNX 384-D)",
          precisionAt1: 0,
          precisionAt5: 0,
          recallAt5: 0,
          mrrScore: 0,
          modeBreakdown: { hybrid: 0, semantic: 0, lexical: 0, ...(a.mode_breakdown || {}) },
        };
      }

      // Fallback for databases where 20261125_audit_remediation.sql is not applied yet.
      const [docsRes, chunksRes, histRes] = await Promise.all([
        supabase.from("documents").select("content_kind"),
        supabase.from("document_chunks").select("id", { count: "exact", head: true }),
        supabase.from("search_history").select("latency_ms, mode"),
      ]);

      if (docsRes.error || chunksRes.error || histRes.error) {
        throw new ApiError(`Analytics query failed: ${docsRes.error?.message || chunksRes.error?.message || histRes.error?.message}`);
      }
      const docs = (docsRes.data || []) as { content_kind?: string }[];
      const totalDocuments = docs.filter((d) => d.content_kind === "document").length;
      const totalCodeFiles = docs.filter((d) => d.content_kind === "code").length;
      const totalChunks = chunksRes.count ?? 0;

      const historyData = (histRes.data || []) as { latency_ms?: number; mode?: string }[];
      const totalSearches = historyData.length;
      const avgLatencyMs =
        totalSearches > 0
          ? +(historyData.reduce((acc, h) => acc + (h.latency_ms || 0), 0) / totalSearches).toFixed(1)
          : 0;

      const modeBreakdown: Record<string, number> = { hybrid: 0, semantic: 0, lexical: 0 };
      for (const h of historyData) {
        const m = h.mode || "hybrid";
        modeBreakdown[m] = (modeBreakdown[m] || 0) + 1;
      }

      return {
        totalDocuments,
        totalCodeFiles,
        totalChunks,
        totalSearches,
        avgLatencyMs,
        ftsStatus: "Online",
        faissStatus: "Online",
        embeddingModel: "Xenova/all-MiniLM-L6-v2 (Client ONNX 384-D)",
        precisionAt1: 0,
        precisionAt5: 0,
        recallAt5: 0,
        mrrScore: 0,
        modeBreakdown,
      };
    }

    return this.request<AnalyticsResponse>();
  }
}

export const apiClient = new ApiClient();
