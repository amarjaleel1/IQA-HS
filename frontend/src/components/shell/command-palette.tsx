"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  ArrowRight,
  BookOpen,
  FlaskConical,
  History,
  LayoutDashboard,
  LucideIcon,
  Search,
  Settings,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import type { NavItem } from "./sidebar";
import { sampleQueries } from "@/data/example-queries";
import { useDialog } from "@/lib/use-dialog";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectView: (view: NavItem) => void;
  onExecuteSearch: (query: string) => void;
}

export function CommandPalette({
  isOpen,
  onClose,
  onSelectView,
  onExecuteSearch,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const dialogRef = useDialog<HTMLDivElement>(isOpen, onClose);

  // Start each opening with an empty box.
  useEffect(() => {
    if (!isOpen) setQuery("");
  }, [isOpen]);

  // Typing selects the direct search (as Enter always did); an empty box selects nothing
  // until the user moves with the arrow keys.
  useEffect(() => setActiveIndex(query.trim() ? 0 : -1), [query]);

  if (!isOpen) return null;

  const quickNav: Array<{ label: string; view: NavItem; icon: LucideIcon }> = [
    { label: "Overview", view: "overview", icon: LayoutDashboard },
    { label: "Compiler Workbench", view: "workbench", icon: Terminal },
    { label: "Hybrid Search", view: "search", icon: Search },
    { label: "Evaluation Lab", view: "evaluation", icon: FlaskConical },
    { label: "Document Library", view: "library", icon: BookOpen },
    { label: "Search History", view: "history", icon: History },
    { label: "Usage Analytics", view: "analytics", icon: Activity },
    { label: "Settings", view: "settings", icon: Settings },
  ];

  const needle = query.trim().toLowerCase();
  const filteredQueries = sampleQueries
    .filter((q) => q.toLowerCase().includes(needle))
    .slice(0, 3);
  const filteredNav = needle
    ? quickNav.filter((item) => item.label.toLowerCase().includes(needle) || item.view.includes(needle))
    : quickNav;

  // One flat, ordered list of actions drives both rendering order and keyboard selection.
  const actions: Array<{ id: string; run: () => void }> = [
    ...(needle ? [{ id: "palette-direct", run: () => onExecuteSearch(query) }] : []),
    ...filteredQueries.map((sq, i) => ({ id: `palette-query-${i}`, run: () => onExecuteSearch(sq) })),
    ...filteredNav.map((item) => ({ id: `palette-view-${item.view}`, run: () => onSelectView(item.view) })),
  ];
  const activeId = activeIndex >= 0 ? actions[Math.min(activeIndex, actions.length - 1)]?.id : undefined;
  const runAction = (index: number) => {
    const action = actions[index];
    if (!action) return;
    action.run();
    onClose();
  };
  const optionProps = (id: string) => ({
    id,
    role: "option" as const,
    "aria-selected": id === activeId,
    className: `nav-link${id === activeId ? " active" : ""}`,
    onMouseEnter: () => setActiveIndex(actions.findIndex((a) => a.id === id)),
  });

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Quick search and navigation"
        className="modal-dialog"
        style={{ maxWidth: "min(580px, calc(100vw - 20px))", padding: 0, overflow: "hidden" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <Search size={18} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
          <input
            autoFocus
            type="text"
            aria-label="Search query or page name"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-options"
            aria-activedescendant={activeId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && actions.length > 0) {
                e.preventDefault();
                setActiveIndex((i) => (Math.min(i, actions.length - 1) + 1) % actions.length);
              } else if (e.key === "ArrowUp" && actions.length > 0) {
                e.preventDefault();
                setActiveIndex((i) => (i <= 0 ? actions.length - 1 : Math.min(i, actions.length) - 1));
              } else if (e.key === "Enter" && activeIndex >= 0) {
                e.preventDefault();
                runAction(Math.min(activeIndex, actions.length - 1));
              }
            }}
            placeholder="Type a natural-language search query or jump to a page..."
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              outline: "none",
              color: "var(--text-main)",
              fontSize: 14,
              fontFamily: "inherit",
            }}
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="btn-icon"
              aria-label="Clear input"
              style={{ width: 24, height: 24 }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            <span className="kbd-shortcut">ESC</span>
          )}
        </div>

        {/* Action content */}
        <div
          id="palette-options"
          role="listbox"
          aria-label="Commands"
          style={{ maxHeight: 380, overflowY: "auto", padding: "12px 10px" }}
        >
          {needle.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  color: "var(--text-faint)",
                  textTransform: "uppercase",
                  padding: "4px 10px",
                  letterSpacing: "0.5px",
                }}
              >
                Execute Direct Search
              </div>
              <button
                type="button"
                {...optionProps("palette-direct")}
                onClick={() => runAction(actions.findIndex((a) => a.id === "palette-direct"))}
                style={{
                  padding: "10px 12px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Sparkles size={16} style={{ color: "var(--accent-text)" }} />
                  <span style={{ color: "var(--text-main)", fontWeight: 600 }}>
                    Search &quot;{query}&quot;
                  </span>
                </div>
                <span className="kbd-shortcut">↵ Enter</span>
              </button>
            </div>
          )}

          {/* Quick Query Presets */}
          <div style={{ marginBottom: 14 }}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "var(--text-faint)",
                textTransform: "uppercase",
                padding: "4px 10px",
                letterSpacing: "0.5px",
              }}
            >
              Suggested Query Prompts
            </div>
            {filteredQueries.map((sq, i) => (
              <button
                type="button"
                key={sq}
                {...optionProps(`palette-query-${i}`)}
                onClick={() => runAction(actions.findIndex((a) => a.id === `palette-query-${i}`))}
                style={{ padding: "8px 12px", fontSize: 12.5 }}
              >
                <Terminal size={14} style={{ color: "var(--info)" }} />
                <span style={{ flex: 1, textAlign: "left" }}>{sq}</span>
                <ArrowRight size={13} style={{ color: "var(--text-faint)" }} />
              </button>
            ))}
          </div>

          {/* Page Jumps */}
          <div>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "var(--text-faint)",
                textTransform: "uppercase",
                padding: "4px 10px",
                letterSpacing: "0.5px",
              }}
            >
              Application Views
            </div>
            {filteredNav.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  key={item.view}
                  {...optionProps(`palette-view-${item.view}`)}
                  onClick={() => runAction(actions.findIndex((a) => a.id === `palette-view-${item.view}`))}
                  style={{ padding: "8px 12px" }}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Footer shortcuts */}
        <div
          style={{
            padding: "8px 16px",
            background: "var(--bg-card-subtle)",
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 11,
            color: "var(--text-muted)",
          }}
        >
          <span>Use natural language or syntax queries</span>
          <div style={{ display: "flex", gap: 8 }}>
            <span><span className="kbd-shortcut">↵</span> to select</span>
            <span><span className="kbd-shortcut">esc</span> to close</span>
          </div>
        </div>
      </div>
    </div>
  );
}
