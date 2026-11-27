export type SourceKind = "document" | "code";
export type SourceType = "PDF" | "DOCX" | "TXT" | "PY" | "JS" | "JAVA";

export type SearchMode = "hybrid" | "semantic" | "lexical";

/** Ranking evidence for one result, taken from the hybrid_search_rrf response. */
export type RankingExplanation = {
  /** 1-based position in the fused ranking (across pages). */
  position: number;
  k: number;
  lexicalRank: number | null;
  vectorRank: number | null;
  /** ts_rank_cd of the keyword match (null when not matched lexically). */
  lexicalScore: number | null;
  /** Cosine similarity 1 − distance (null when not in the vector candidates). */
  vectorSimilarity: number | null;
  lexicalContribution: number;
  vectorContribution: number;
  rrfScore: number;
};

export type SearchResult = {
  id: string;
  documentId?: string;
  fileName?: string;
  explain?: RankingExplanation;
  title: string;
  path: string;
  kind: SourceKind;
  type: SourceType;
  description: string;
  preview: string;
  location: string;
  size?: string;
  language?: string;
  symbol?: string;
  score: number;
  lexicalRank?: number;
  semanticRank?: number;
  matchType?: "hybrid" | "semantic" | "lexical";
  updated: string;
  tags: string[];
};

export type IndexedFile = {
  id: string;
  name: string;
  path: string;
  kind: SourceKind;
  type: SourceType;
  size: string;
  rawSize: number;
  chunks: number;
  status: "Indexed" | "Processing" | "Error";
  updated: string;
  contentPreview?: string;
};

export type SearchHistoryEntry = {
  id: string;
  query: string;
  timestamp: string;
  date: string;
  mode: SearchMode;
  resultsCount: number;
  latencyMs: number;
  topResultTitle?: string;
  filtersApplied?: {
    kind?: string;
    type?: string;
  };
};

export type SystemMetrics = {
  totalDocuments: number;
  totalCodeFiles: number;
  totalChunks: number;
  totalSearches: number;
  avgLatencyMs: number;
  ftsStatus: "Online" | "Degraded" | "Offline";
  faissStatus: "Online" | "Degraded" | "Offline";
  embeddingModel: string;
  precisionAt1: number;
  precisionAt5: number;
  recallAt5: number;
  mrrScore: number;
};

export type AppTheme = "dark" | "light" | "system";

export type AppSettings = {
  theme: AppTheme;
  defaultSearchMode: SearchMode;
  resultsPerPage: number;
  autoHighlight: boolean;
  enableVoiceInput: boolean;
  voiceLanguage: string;
  showCompilerDrawer: boolean;
  compactMode: boolean;
};
