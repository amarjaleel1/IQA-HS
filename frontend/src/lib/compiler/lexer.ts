import type { Diagnostic, Span, Token, TokenKind } from "./types";
import { makeDiagnostic, positionOf } from "./diagnostics";

/** Contextual keyword tables. Canonical values are what later stages see. */
export const ACTIONS = new Set(["find", "show", "search", "locate", "get", "list", "fetch"]);

export const TARGETS: ReadonlyMap<string, string> = new Map([
  ["function", "function"],
  ["functions", "function"],
  ["method", "function"],
  ["methods", "function"],
  ["class", "class"],
  ["classes", "class"],
  ["code", "code"],
  ["file", "file"],
  ["files", "file"],
  ["document", "document"],
  ["documents", "document"],
  ["doc", "document"],
  ["docs", "document"],
  ["note", "document"],
  ["notes", "document"],
  ["paper", "document"],
  ["papers", "document"],
]);

export const LANGUAGES: ReadonlyMap<string, string> = new Map([
  ["python", "python"],
  ["py", "python"],
  ["javascript", "javascript"],
  ["js", "javascript"],
  ["java", "java"],
  ["typescript", "typescript"],
  ["ts", "typescript"],
]);

export const RELATIONS = new Set([
  "that",
  "which",
  "where",
  "with",
  "about",
  "for",
  "on",
  "in",
  "related",
  "to",
  "regarding",
  "containing",
]);

export const LIMIT_WORDS = new Set(["limit", "top", "first"]);

const WORD_START = /[\p{L}\p{N}_#+]/u;
const WORD_CONT = /[\p{L}\p{M}\p{N}_#+.'-]/u;
/** Punctuation that natural-language queries contain and that carries no meaning. */
const IGNORED_PUNCTUATION = new Set([",", ".", "?", "!", ";"]);

function isControl(ch: string): boolean {
  return /\p{C}/u.test(ch) && ch !== "\t" && ch !== "\n" && ch !== "\r";
}

export type LexResult = { tokens: Token[]; diagnostics: Diagnostic[] };

/**
 * Single-pass scanner. Errors are collected (not thrown) so the workbench can show every
 * problem at once; the driver stops after this stage when any error was reported.
 */
export function lex(source: string): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  let i = 0;

  const push = (kind: TokenKind, value: string, start: number, end: number) => {
    const { line, column } = positionOf(source, start);
    tokens.push({ kind, value, lexeme: source.slice(start, end), span: { start, end }, line, column });
  };
  const error = (code: string, message: string, span: Span, hint?: string, severity: "error" | "warning" = "error") =>
    diagnostics.push(makeDiagnostic(source, { code, severity, stage: "lexer", message, span, hint }));

  while (i < source.length) {
    const ch = source[i];

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }

    if (isControl(ch)) {
      error("L001", `Invalid control character U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}.`, { start: i, end: i + 1 });
      i++;
      continue;
    }

    if (ch === '"') {
      const start = i;
      let j = i + 1;
      while (j < source.length && source[j] !== '"' && source[j] !== "\n" && source[j] !== "\r") j++;
      if (j >= source.length || source[j] !== '"') {
        error("L002", "Unterminated phrase: a quoted phrase must close on the same line.", { start, end: j }, 'Add the closing quote, e.g. "neural networks".');
        i = j;
        continue;
      }
      let badControl = false;
      for (let k = start + 1; k < j; k++) {
        if (isControl(source[k])) {
          error("L001", `Invalid control character U+${source[k].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}.`, { start: k, end: k + 1 });
          badControl = true;
        }
      }
      if (badControl) {
        i = j + 1;
        continue;
      }
      const body = source.slice(start + 1, j).trim().replace(/\s+/g, " ");
      if (!body) {
        error("L003", "Empty phrase.", { start, end: j + 1 }, "Remove the empty quotes or put words between them.");
      } else {
        push("PHRASE", body, start, j + 1);
      }
      i = j + 1;
      continue;
    }

    if (ch === "(") {
      push("LPAREN", ch, i, i + 1);
      i++;
      continue;
    }
    if (ch === ")") {
      push("RPAREN", ch, i, i + 1);
      i++;
      continue;
    }
    if (ch === ":") {
      push("COLON", ch, i, i + 1);
      i++;
      continue;
    }

    // '-' directly before a term or phrase, at the start of a token, is negation.
    if (ch === "-") {
      const next = source[i + 1];
      if (next !== undefined && (next === '"' || WORD_START.test(next))) {
        push("MINUS", ch, i, i + 1);
        i++;
        continue;
      }
    }

    if (WORD_START.test(ch)) {
      const start = i;
      let j = i + 1;
      while (j < source.length && WORD_CONT.test(source[j])) j++;
      // Trailing sentence punctuation is not part of the word ("files." / "users'").
      while (j > start + 1 && /[.'-]/.test(source[j - 1])) j--;
      const lexeme = source.slice(start, j);
      const lower = lexeme.toLowerCase();

      if (source[j] === ":") {
        push("FIELD", lower, start, j);
      } else if (/^\d+$/.test(lexeme)) {
        push("NUMBER", lexeme, start, j);
      } else if (lower === "or") {
        push("OR", "or", start, j);
      } else if (lower === "and") {
        push("AND", "and", start, j);
      } else if (lexeme === "NOT") {
        // Upper case only: "functions that do not close files" stays natural language.
        push("NOT", "not", start, j);
      } else if (ACTIONS.has(lower)) {
        push("ACTION", lower, start, j);
      } else if (TARGETS.has(lower)) {
        push("TARGET", TARGETS.get(lower)!, start, j);
      } else if (LANGUAGES.has(lower)) {
        push("LANGUAGE", LANGUAGES.get(lower)!, start, j);
      } else if (RELATIONS.has(lower)) {
        push("RELATION", lower, start, j);
      } else if (LIMIT_WORDS.has(lower)) {
        push("LIMIT", lower, start, j);
      } else {
        push("WORD", lexeme, start, j);
      }
      i = j;
      continue;
    }

    if (IGNORED_PUNCTUATION.has(ch) || ch === "-" || ch === "'") {
      i++;
      continue;
    }

    error("L004", `Unexpected character '${ch}' was ignored.`, { start: i, end: i + 1 }, undefined, "warning");
    i++;
  }

  const { line, column } = positionOf(source, source.length);
  tokens.push({ kind: "EOF", value: "", lexeme: "", span: { start: source.length, end: source.length }, line, column });
  return { tokens, diagnostics };
}
