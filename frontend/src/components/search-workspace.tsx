"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppSettings,
  IndexedFile,
  SearchHistoryEntry,
  SearchMode,
  SearchResult,
} from "@/types/search";
import { initialQuery } from "@/data/example-queries";
import type { Compilation, ResolvedFilter } from "@/lib/compiler";
import {
  apiClient,
  ApiError,
  QueryCompileError,
  type AnalyticsResponse,
  type HealthResponse,
} from "@/lib/api-client";
import { validateUploads } from "@/lib/upload-validation";
import { yieldToMain } from "@/lib/scheduler";

import { Sidebar, type NavItem } from "./shell/sidebar";
import { Header } from "./shell/header";
import { CommandPalette } from "./shell/command-palette";
import { BackendBanner } from "./shell/backend-banner";
import { OverviewView } from "./views/overview-view";
import { SearchView, DEFAULT_REQUEST, type SearchRequest } from "./views/search-view";
import { CompilerWorkbenchView } from "./views/compiler-workbench-view";
import { EvaluationView } from "./views/evaluation-view";
import { LibraryView } from "./views/library-view";
import { HistoryView } from "./views/history-view";
import { AnalyticsView } from "./views/analytics-view";
import { SettingsView } from "./views/settings-view";
import { PreviewModal } from "./modals/preview-modal";
import { Toast, type ToastTone } from "./ui/toast";

export type BackendStatus = "checking" | "online" | "offline";

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "light",
  defaultSearchMode: "hybrid",
  resultsPerPage: 10,
  autoHighlight: true,
  enableVoiceInput: true,
  voiceLanguage: "en-US",
  showCompilerDrawer: false,
  compactMode: false,
};

const SETTINGS_KEY = "iqa.settings.v1";

/** Views that render Supabase-owned data and therefore refresh it when opened. */
const DATA_VIEWS: ReadonlySet<NavItem> = new Set<NavItem>(["overview", "library", "history", "analytics"]);

function loadStoredSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    /* storage unavailable or corrupt: fall back to defaults */
  }
  return DEFAULT_SETTINGS;
}

function resolveTheme(theme: AppSettings["theme"]): "dark" | "light" {
  if (theme !== "system") return theme;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Unexpected error";
}

export function SearchWorkspace() {
  // Navigation & view state
  const [currentView, setCurrentView] = useState<NavItem>("search");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  // Settings (persisted per-browser)
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [resolvedTheme, setResolvedTheme] = useState<"dark" | "light">("light");
  const settingsLoaded = useRef(false);

  // Backend connectivity
  const [backendStatus, setBackendStatus] = useState<BackendStatus>("checking");
  const [health, setHealth] = useState<HealthResponse | null>(null);

  // Search state. `results` is null until the user actually runs a search.
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState(0);
  const [compilation, setCompilation] = useState<Compilation | null>(null);
  const [compileError, setCompileError] = useState<Compilation | null>(null);
  const [searchRequest, setSearchRequest] = useState<SearchRequest>(DEFAULT_REQUEST);
  const [totalHits, setTotalHits] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const [relaxedFilters, setRelaxedFilters] = useState<ResolvedFilter[]>([]);
  const [lastSearchMode, setLastSearchMode] = useState<SearchMode | null>(null);
  const searchSeq = useRef(0);
  const refreshSeq = useRef(0);

  // Backend-provided data. `null` = not loaded (never substituted with sample data).
  const [files, setFiles] = useState<IndexedFile[] | null>(null);
  const [history, setHistory] = useState<SearchHistoryEntry[] | null>(null);
  const [metrics, setMetrics] = useState<AnalyticsResponse | null>(null);

  // Overlays & feedback
  const [previewItem, setPreviewItem] = useState<SearchResult | IndexedFile | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone }>({
    message: "",
    tone: "success",
  });
  const notify = useCallback((message: string, tone: ToastTone = "success") => {
    setToast({ message, tone });
  }, []);
  const closeToast = useCallback(() => setToast((t) => ({ ...t, message: "" })), []);

  // Restore saved settings after mount (avoids SSR hydration mismatch).
  useEffect(() => {
    setSettings(loadStoredSettings());
    settingsLoaded.current = true;
  }, []);

  // Apply the theme (and follow the OS while in "system" mode).
  useEffect(() => {
    const applyTheme = () => {
      const resolved = resolveTheme(settings.theme);
      document.documentElement.setAttribute("data-theme", resolved);
      setResolvedTheme(resolved);
    };

    applyTheme();

    if (settings.theme === "system") {
      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      const handler = () => applyTheme();
      mediaQuery.addEventListener("change", handler);
      return () => mediaQuery.removeEventListener("change", handler);
    }
  }, [settings.theme]);

  // Persist settings. Kept separate from the theme effect: that effect returns early in
  // "system" mode, which used to skip saving every settings change.
  useEffect(() => {
    if (!settingsLoaded.current) return;
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore: persistence is a convenience only */
    }
  }, [settings]);

  // Pre-warm ONNX embedding model during idle time to prevent first-query latency spikes
  useEffect(() => {
    if (typeof window === "undefined") return;
    const idleTimer = setTimeout(() => {
      import("@/lib/embeddings/web-embedder")
        .then((m) => m.getWebEmbedder().catch(() => {}))
        .catch(() => {});
    }, 1500);
    return () => clearTimeout(idleTimer);
  }, []);

  // Global shortcut: Ctrl/Cmd+K opens the palette
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Escape closes the mobile navigation drawer.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNavOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileNavOpen]);

  /** Load everything the backend owns. Failures leave the value `null` (unknown), never fake data. */
  const refreshBackendData = useCallback(async () => {
    const seq = ++refreshSeq.current;
    const [h, f, hist, m] = await Promise.allSettled([
      apiClient.checkHealth(),
      apiClient.listFiles(),
      apiClient.getHistory(),
      apiClient.getAnalytics(),
    ]);
    // A newer refresh started while this one was in flight: its results win.
    if (seq !== refreshSeq.current) return;

    if (h.status === "fulfilled") {
      setHealth(h.value);
      setBackendStatus("online");
    } else {
      setHealth(null);
      setBackendStatus("offline");
    }
    // A failed slice becomes unknown (null) rather than keeping stale data on screen.
    setFiles(f.status === "fulfilled" ? f.value : null);
    setHistory(hist.status === "fulfilled" ? hist.value : null);
    setMetrics(m.status === "fulfilled" ? m.value : null);
  }, []);

  // Load on mount, then again only when a view that displays backend-owned data is opened
  // (search/analyzer/pipeline/settings are local and do not need four Supabase round-trips).
  const initialLoadDone = useRef(false);
  useEffect(() => {
    if (initialLoadDone.current && !DATA_VIEWS.has(currentView)) return;
    initialLoadDone.current = true;
    void refreshBackendData();
  }, [currentView, refreshBackendData]);

  const loadFilePreview = useCallback((id: string) => apiClient.getFilePreview(id), []);

  const handleRetryConnection = async () => {
    setBackendStatus("checking");
    await yieldToMain();
    await refreshBackendData();
  };

  const handleExecuteSearch = useCallback(
    async (
      searchQuery: string,
      mode: SearchMode = settings.defaultSearchMode,
      request: SearchRequest = DEFAULT_REQUEST
    ) => {
      const trimmed = searchQuery.trim();
      if (!trimmed) return;
      const seq = ++searchSeq.current;
      setQuery(trimmed);
      setSearchLoading(true);
      setSearchError(null);
      setCompileError(null);
      setSearchRequest(request);
      setCurrentView("search");
      // Yield to the browser render engine so loading states paint immediately (<16ms INP)
      await yieldToMain();

      try {
        const response = await apiClient.search(trimmed, {
          mode,
          limit: settings.resultsPerPage,
          kind: request.kind,
          type: request.type,
          page: request.page,
        });
        if (seq !== searchSeq.current) return; // a newer search superseded this one
        setResults(response.results);
        setLatencyMs(response.latencyMs);
        setCompilation(response.compilation);
        setTotalHits(response.totalHits);
        setPageSize(response.pageSize);
        setRelaxedFilters(response.relaxedFilters);
        setLastSearchMode(mode);
        setBackendStatus("online");

        // The backend records each search; refresh derived data (non-fatal if it fails).
        const [hist, m] = await Promise.allSettled([apiClient.getHistory(), apiClient.getAnalytics()]);
        if (seq !== searchSeq.current) return;
        if (hist.status === "fulfilled") setHistory(hist.value);
        if (m.status === "fulfilled") setMetrics(m.value);
      } catch (err) {
        if (seq !== searchSeq.current) return;
        if (err instanceof QueryCompileError) {
          setCompileError(err.compilation);
        } else {
          setSearchError(errorMessage(err));
        }
        setResults(null);
        setCompilation(null);
        if (err instanceof ApiError && err.network) setBackendStatus("offline");
      } finally {
        if (seq === searchSeq.current) setSearchLoading(false);
      }
    },
    [settings.defaultSearchMode, settings.resultsPerPage]
  );

  const handleUploadFiles = async (selected: File[]) => {
    const { valid, rejected } = validateUploads(selected);
    if (rejected.length > 0) {
      const detail = rejected.map((r) => `${r.name} (${r.reason})`).join(", ");
      notify(`Skipped ${rejected.length} file(s): ${detail}`, "error");
      if (valid.length === 0) return;
    }

    notify(`Uploading and indexing ${valid.length} file(s)…`);
    const failures: string[] = [];
    let succeeded = 0;
    let replaced = 0;
    let unchanged = 0;

    // One request per file so a single bad file cannot hide the others' results.
    for (const file of valid) {
      try {
        const { uploaded } = await apiClient.uploadFiles([file]);
        for (const u of uploaded) {
          if (u.outcome === "unchanged") unchanged += 1;
          else {
            succeeded += 1;
            if (u.outcome === "replaced") replaced += 1;
          }
        }
      } catch (err) {
        failures.push(`${file.name}: ${errorMessage(err)}`);
        if (err instanceof ApiError && err.network) {
          setBackendStatus("offline");
          break;
        }
      }
    }

    await refreshBackendData();

    if (failures.length > 0) {
      const prefix = succeeded > 0 ? `Indexed ${succeeded}, failed ${failures.length}. ` : "Upload failed. ";
      notify(prefix + failures.join(" · "), "error");
    } else {
      const parts = [];
      if (succeeded > 0) parts.push(`Indexed ${succeeded} file(s)${replaced ? ` (${replaced} replaced an older version)` : ""}`);
      if (unchanged > 0) parts.push(`${unchanged} unchanged file(s) were already indexed and skipped`);
      if (parts.length) notify(`${parts.join(". ")}.`);
    }
  };

  const handleDeleteFile = async (id: string) => {
    try {
      await apiClient.deleteFile(id);
      await refreshBackendData();
      notify("File removed from the index.");
    } catch (err) {
      notify(`Failed to delete file: ${errorMessage(err)}`, "error");
    }
  };

  const handleClearHistory = async () => {
    try {
      await apiClient.clearHistory();
      setHistory([]);
      const updated = await apiClient.getAnalytics().catch(() => null);
      if (updated) setMetrics(updated);
      notify("Search history cleared.");
    } catch (err) {
      notify(`Failed to clear history: ${errorMessage(err)}`, "error");
    }
  };

  const handleResetSettings = () => {
    setSettings(DEFAULT_SETTINGS);
    notify("Settings reset to defaults.");
  };

  const openAnalyzerFor = (q: string) => {
    setQuery(q);
    setCurrentView("workbench");
  };

  return (
    <div className={`app-container ${settings.compactMode ? "compact" : ""}`}>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <Sidebar
        currentView={currentView}
        onSelectView={setCurrentView}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        totalFiles={files?.length ?? null}
        backendStatus={backendStatus}
      />

      <div className={`main-wrapper ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
        <Header
          currentView={currentView}
          theme={resolvedTheme}
          onToggleTheme={() =>
            // Toggle what is on screen: in "system" mode on a dark OS the old check
            // (theme === "dark") picked "dark" again and the click did nothing.
            setSettings((prev) => ({ ...prev, theme: resolvedTheme === "dark" ? "light" : "dark" }))
          }
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          backendStatus={backendStatus}
          health={health}
          onRetryConnection={handleRetryConnection}
        />

        <main id="main-content" tabIndex={-1} style={{ flex: 1 }}>
          {backendStatus === "offline" && <BackendBanner onRetry={handleRetryConnection} />}

          {currentView === "overview" && (
            <OverviewView
              metrics={metrics}
              files={files}
              recentHistory={history}
              onNavigate={setCurrentView}
              onExecuteSearch={handleExecuteSearch}
            />
          )}

          {currentView === "search" && (
            <SearchView
              query={query}
              onQueryChange={setQuery}
              onExecuteSearch={handleExecuteSearch}
              results={results}
              loading={searchLoading}
              error={searchError}
              latencyMs={latencyMs}
              compilation={compilation}
              compileError={compileError}
              totalHits={totalHits}
              request={searchRequest}
              pageSize={pageSize}
              relaxedFilters={relaxedFilters}
              executedMode={lastSearchMode}
              onOpenPreview={setPreviewItem}
              onOpenCompilerForQuery={openAnalyzerFor}
              onNotify={notify}
              settings={settings}
            />
          )}

          {currentView === "workbench" && (
            <CompilerWorkbenchView initialQuery={query} onExecuteInSearch={(q) => handleExecuteSearch(q)} />
          )}

          {currentView === "evaluation" && <EvaluationView />}

          {currentView === "library" && (
            <LibraryView
              files={files}
              onUploadFiles={handleUploadFiles}
              onDeleteFile={handleDeleteFile}
              onPreviewFile={setPreviewItem}
            />
          )}

          {currentView === "history" && (
            <HistoryView
              history={history}
              onReRunSearch={handleExecuteSearch}
              onClearHistory={handleClearHistory}
              onAnalyzeQuery={openAnalyzerFor}
            />
          )}

          {currentView === "analytics" && <AnalyticsView metrics={metrics} health={health} />}

          {currentView === "settings" && (
            <SettingsView
              settings={settings}
              onUpdateSettings={(newVals) => setSettings((prev) => ({ ...prev, ...newVals }))}
              onResetSettings={handleResetSettings}
            />
          )}
        </main>
      </div>

      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onSelectView={setCurrentView}
        onExecuteSearch={handleExecuteSearch}
      />

      <PreviewModal
        item={previewItem}
        onClose={() => setPreviewItem(null)}
        loadFilePreview={loadFilePreview}
      />

      <Toast message={toast.message} tone={toast.tone} onClose={closeToast} />
    </div>
  );
}
