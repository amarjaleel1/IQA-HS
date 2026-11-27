/**
 * Component regression tests for audit findings FE-01..FE-05 and FE-07
 * (see AUDIT_REMEDIATION.md).
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PreviewModal } from "@/components/modals/preview-modal";
import { SearchView } from "@/components/views/search-view";
import { LibraryView } from "@/components/views/library-view";
import { HistoryView } from "@/components/views/history-view";
import { CommandPalette } from "@/components/shell/command-palette";
import { DEFAULT_SETTINGS, SearchWorkspace } from "@/components/search-workspace";
import { compile } from "@/lib/compiler";
import type { IndexedFile, SearchHistoryEntry } from "@/types/search";

const SETTINGS_KEY = "iqa.settings.v1";

function mockColorScheme(dark: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("dark") ? dark : !dark,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

const file = (over: Partial<IndexedFile> = {}): IndexedFile => ({
  id: "f1",
  name: "notes.txt",
  path: "/u/notes.txt",
  kind: "document",
  type: "TXT",
  size: "1 KB",
  rawSize: 1024,
  chunks: 2,
  status: "Indexed",
  updated: "2026-01-01",
  ...over,
});

describe("FE-01 / FE-05: SearchWorkspace theme and settings", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("keeps saved settings while in system theme (they used to be replaced on reload)", async () => {
    mockColorScheme(true);
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, theme: "system", resultsPerPage: 25 }));
    render(<SearchWorkspace />);
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("dark"));
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "{}");
      expect(saved.theme).toBe("system");
      expect(saved.resultsPerPage).toBe(25);
    });
  });

  it("header toggle switches the visible theme when in system mode on a dark OS", async () => {
    mockColorScheme(true);
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, theme: "system" }));
    render(<SearchWorkspace />);
    const toggle = await screen.findByRole("button", { name: "Switch to light theme" });
    await userEvent.click(toggle);
    await waitFor(() => expect(document.documentElement.getAttribute("data-theme")).toBe("light"));
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || "{}").theme).toBe("light");
  });
});

describe("FE-02: library file preview", () => {
  it("loads the file's indexed text on demand", async () => {
    const load = vi.fn().mockResolvedValue("def parse_csv(path): ...");
    render(<PreviewModal item={file()} onClose={() => {}} loadFilePreview={load} />);
    expect(screen.getByText("Loading preview…")).toBeInTheDocument();
    expect(await screen.findByText("def parse_csv(path): ...")).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith("f1");
    expect(screen.queryByText(/No preview available/)).not.toBeInTheDocument();
  });

  it("shows an error state when loading fails", async () => {
    const load = vi.fn().mockRejectedValue(new Error("permission denied"));
    render(<PreviewModal item={file()} onClose={() => {}} loadFilePreview={load} />);
    expect(await screen.findByText(/Preview unavailable: permission denied/)).toBeInTheDocument();
  });

  it("ignores a late response for a file that is no longer shown", async () => {
    let resolveFirst: (v: string) => void = () => {};
    const load = vi
      .fn()
      .mockImplementationOnce(() => new Promise<string>((r) => (resolveFirst = r)))
      .mockResolvedValueOnce("second file text");
    const { rerender } = render(<PreviewModal item={file()} onClose={() => {}} loadFilePreview={load} />);
    rerender(<PreviewModal item={file({ id: "f2", name: "b.txt" })} onClose={() => {}} loadFilePreview={load} />);
    expect(await screen.findByText("second file text")).toBeInTheDocument();
    await act(async () => resolveFirst("first file text"));
    expect(screen.queryByText("first file text")).not.toBeInTheDocument();
  });
});

describe("FE-03: voice search lifecycle", () => {
  type Rec = {
    onresult: ((e: unknown) => void) | null;
    onerror: ((e: unknown) => void) | null;
    onend: (() => void) | null;
    start: () => void;
    stop: () => void;
  };
  let instances: Rec[] = [];
  beforeEach(() => {
    instances = [];
    class FakeRecognition {
      lang = "";
      interimResults = false;
      maxAlternatives = 1;
      onresult: Rec["onresult"] = null;
      onerror: Rec["onerror"] = null;
      onend: Rec["onend"] = null;
      start = vi.fn();
      stop = vi.fn();
      constructor() {
        instances.push(this as unknown as Rec);
      }
    }
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
  });
  afterEach(() => {
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  });

  const props = (over: Partial<React.ComponentProps<typeof SearchView>> = {}) => ({
    query: "csv",
    onQueryChange: vi.fn(),
    onExecuteSearch: vi.fn(),
    results: null,
    loading: false,
    error: null,
    latencyMs: 0,
    compilation: null,
    executedMode: null,
    onOpenPreview: vi.fn(),
    onOpenCompilerForQuery: vi.fn(),
    onNotify: vi.fn(),
    settings: DEFAULT_SETTINGS,
    ...over,
  });

  it("detaches recognition handlers on unmount so a late transcript cannot search", async () => {
    const p = props();
    const { unmount } = render(<SearchView {...p} />);
    await userEvent.click(screen.getByRole("button", { name: "Search by voice" }));
    const rec = instances[0];
    unmount();
    expect(rec.stop).toHaveBeenCalled();
    rec.onresult?.({ results: [[{ transcript: "late words" }]] });
    expect(p.onExecuteSearch).not.toHaveBeenCalled();
  });

  it("uses the mode selected while listening, not the one captured at start", async () => {
    const p = props();
    render(<SearchView {...p} />);
    await userEvent.click(screen.getByRole("button", { name: "Search by voice" }));
    await userEvent.click(screen.getByRole("button", { name: /Keyword Only/ }));
    act(() => instances[0].onresult?.({ results: [[{ transcript: "spoken query" }]] }));
    expect(p.onExecuteSearch).toHaveBeenCalledWith("spoken query", "lexical", { kind: "all", type: "ALL", page: 0 });
  });

  it("FE-07: 'Open in Workbench' opens the query that was executed, not the edited input", async () => {
    const p = props({
      query: "edited but not run",
      compilation: compile("find csv parser"),
      results: [],
    });
    render(<SearchView {...p} />);
    await userEvent.click(screen.getByRole("button", { name: /Open in Workbench/ }));
    expect(p.onOpenCompilerForQuery).toHaveBeenCalledWith("find csv parser");
  });
});

describe("FE-04: library delete and drop locking", () => {
  afterEach(() => vi.useRealTimers());

  it("does not auto-cancel the confirmation while the delete is in flight", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let finish: () => void = () => {};
    const onDeleteFile = vi.fn(() => new Promise<void>((r) => (finish = r)));
    render(<LibraryView files={[file()]} onUploadFiles={vi.fn()} onDeleteFile={onDeleteFile} onPreviewFile={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete notes.txt" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm deleting notes.txt" }));
    await act(async () => {
      vi.advanceTimersByTime(7000);
    });
    const confirm = screen.getByRole("button", { name: "Confirm deleting notes.txt" });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent("Deleting…");
    await act(async () => finish());
    expect(onDeleteFile).toHaveBeenCalledTimes(1);
  });

  it("ignores a drop while an upload is already running", async () => {
    let finish: () => void = () => {};
    const onUploadFiles = vi.fn(() => new Promise<void>((r) => (finish = r)));
    render(<LibraryView files={[]} onUploadFiles={onUploadFiles} onDeleteFile={vi.fn()} onPreviewFile={vi.fn()} />);
    const zone = screen.getByTestId("drop-zone");
    const drop = () =>
      fireEvent.drop(zone, { dataTransfer: { files: [new File(["x"], "a.txt")] } });
    await act(async () => drop());
    await act(async () => drop());
    expect(onUploadFiles).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});

describe("FE-07: history entries", () => {
  const entry = (over: Partial<SearchHistoryEntry> = {}): SearchHistoryEntry => ({
    id: "h1",
    query: "csv parser",
    timestamp: "10:00",
    date: "2026-01-01",
    mode: "lexical",
    resultsCount: 0,
    latencyMs: 12,
    filtersApplied: {},
    ...over,
  });

  it("does not claim a top match for a zero-hit search", () => {
    render(<HistoryView history={[entry()]} onReRunSearch={vi.fn()} onClearHistory={vi.fn()} onAnalyzeQuery={vi.fn()} />);
    expect(screen.queryByText(/Top Match/)).not.toBeInTheDocument();
    expect(screen.queryByText("Matched")).not.toBeInTheDocument();
  });

  it("styles the badge by the actual search mode", () => {
    render(<HistoryView history={[entry()]} onReRunSearch={vi.fn()} onClearHistory={vi.fn()} onAnalyzeQuery={vi.fn()} />);
    const badge = screen.getByText("LEXICAL");
    expect(badge.className).toContain("badge-lexical");
    expect(badge.className).not.toContain("badge-hybrid");
  });
});

describe("FE-06: command palette", () => {
  const setup = () => {
    const p = { isOpen: true, onClose: vi.fn(), onSelectView: vi.fn(), onExecuteSearch: vi.fn() };
    render(<CommandPalette {...p} />);
    return p;
  };

  it("offers the Overview page", () => {
    setup();
    expect(screen.getByRole("option", { name: /^Overview$/ })).toBeInTheDocument();
  });

  it("filters page links by the typed text", async () => {
    setup();
    await userEvent.type(screen.getByRole("combobox"), "history");
    expect(screen.getByRole("option", { name: /Search History/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /^Overview$/ })).not.toBeInTheDocument();
  });

  it("Enter still runs the direct search for typed text", async () => {
    const p = setup();
    await userEvent.type(screen.getByRole("combobox"), "csv parser{Enter}");
    expect(p.onExecuteSearch).toHaveBeenCalledWith("csv parser");
    expect(p.onClose).toHaveBeenCalled();
  });

  it("arrow keys move the selection and Enter activates it", async () => {
    const p = setup();
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "library");
    await userEvent.keyboard("{ArrowDown}");
    const option = screen.getByRole("option", { name: /Document Library/ });
    expect(option).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", option.id);
    await userEvent.keyboard("{Enter}");
    expect(p.onSelectView).toHaveBeenCalledWith("library");
    expect(p.onExecuteSearch).not.toHaveBeenCalled();
  });

  it("Enter on an empty box does nothing", async () => {
    const p = setup();
    await userEvent.type(screen.getByRole("combobox"), "{Enter}");
    expect(p.onExecuteSearch).not.toHaveBeenCalled();
    expect(p.onSelectView).not.toHaveBeenCalled();
  });
});

describe("FE-08: markup fixes", () => {
  it("renders the informational trace notice without the error-banner styling alone", async () => {
    const { TraceSourceNotice } = await import("@/components/ui/trace-source-notice");
    render(<TraceSourceNotice source="local" error={null} />);
    expect(screen.getByTestId("trace-local-notice").className).toContain("info-banner");
  });

  it("does not put display:flex on overview table cells", async () => {
    const { OverviewView } = await import("@/components/views/overview-view");
    const { container } = render(
      <OverviewView metrics={null} files={[file()]} recentHistory={[]} onNavigate={vi.fn()} onExecuteSearch={vi.fn()} />
    );
    const cells = Array.from(container.querySelectorAll("td"));
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((td) => (td as HTMLElement).style.display !== "flex")).toBe(true);
  });
});
