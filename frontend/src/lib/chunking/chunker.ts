/**
 * Document and code chunking utilities ported from Python chunking pipeline.
 */

export function splitIdentifier(identifier: string): string {
  const spaced = identifier.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return spaced.replace(/[_\s]+/g, " ").trim();
}

export function searchableCode(
  symbolName: string,
  signature: string,
  documentation: string,
  identifiers: string[],
  source: string
): string {
  const parts = [
    symbolName,
    splitIdentifier(symbolName),
    signature,
    documentation,
    identifiers.map(splitIdentifier).join(" "),
    source,
  ];
  return parts.filter(Boolean).join("\n");
}

export interface DocumentChunkSpec {
  chunkText: string;
  sourceKind: "document" | "code";
  pageNumber?: number;
  lineStart?: number;
  lineEnd?: number;
  symbolName?: string;
  symbolKind?: string;
  language?: string;
  identifiers: string[];
}

/**
 * Splits prose text into sliding-window word chunks.
 * Default: 180 words with 30 words overlap (matching Python chunk_documents).
 */
export function chunkProseText(
  text: string,
  // Undefined unless the caller really knows the page: the browser extractors do not track
  // pages, and a default of 1 made every TXT/DOCX/PDF result claim "Page 1".
  pageNumber?: number,
  maxWords: number = 180,
  overlapWords: number = 30
): DocumentChunkSpec[] {
  const words = text.match(/\S+/g) || [];
  if (words.length === 0) return [];

  const chunks: DocumentChunkSpec[] = [];
  const step = Math.max(1, maxWords - overlapWords);

  for (let start = 0; start < words.length; start += step) {
    const slice = words.slice(start, start + maxWords);
    if (slice.length === 0) break;

    chunks.push({
      chunkText: slice.join(" "),
      sourceKind: "document",
      pageNumber,
      identifiers: [],
    });

    if (start + maxWords >= words.length) {
      break;
    }
  }

  return chunks;
}

const IDENTIFIER_PATTERN = /[A-Za-z_][A-Za-z0-9_]{2,}/g;
const CLASS_PATTERN = /\bclass\s+([A-Za-z_$][\w$]*)/;
// Only real function/method definitions count; plain `const x = 5` or a Java field such as
// `private int count;` is not a function.
const FUNCTION_PATTERNS: RegExp[] = [
  /\bdef\s+([A-Za-z_]\w*)\s*\(/, // Python
  /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/, // JS function declarations
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/, // JS function expressions / arrows
  /\b(?:public|private|protected)\s+(?:(?:static|final|abstract|synchronized|async|override)\s+)*[\w<>[\],.?]+\s+([A-Za-z_]\w*)\s*\(/, // Java/C#/TS methods
];

function findFunctionName(content: string): string | undefined {
  let best: { index: number; name: string } | undefined;
  for (const pattern of FUNCTION_PATTERNS) {
    const m = pattern.exec(content);
    if (m && (best === undefined || m.index < best.index)) best = { index: m.index, name: m[1] };
  }
  return best?.name;
}

/**
 * Splits source code into line-aware chunks.
 * Default: 250 lines with 20 lines overlap (matching Python chunk_code_symbols).
 */
export function chunkSourceCode(
  code: string,
  fileName: string,
  language: string,
  maxLines: number = 250,
  overlapLines: number = 20
): DocumentChunkSpec[] {
  const lines = code.split(/\r?\n/);
  // Whitespace-only sources have nothing to index (they produced a filename-only chunk).
  if (!code.trim()) return [];

  // Identify top-level classes or functions using regex heuristics
  const chunks: DocumentChunkSpec[] = [];
  const step = Math.max(1, maxLines - overlapLines);

  for (let start = 0; start < lines.length; start += step) {
    const selected = lines.slice(start, start + maxLines);
    if (selected.length === 0) break;

    const startLine = start + 1;
    const endLine = start + selected.length;
    const content = selected.join("\n");

    // Check if chunk contains function or class definition
    let symbolKind: string | undefined;
    let symbolName: string | undefined;

    const classMatch = content.match(CLASS_PATTERN);
    const funcName = findFunctionName(content);

    if (classMatch) {
      symbolKind = "class";
      symbolName = classMatch[1];
    } else if (funcName) {
      symbolKind = "function";
      symbolName = funcName;
    }

    // Identifiers are collected per chunk; a file-wide list capped at 50 used to leave
    // later chunks of long files with little or no identifier metadata.
    const chunkIdentifiers = Array.from(new Set(content.match(IDENTIFIER_PATTERN) || [])).slice(0, 20);
    const enrichedText = searchableCode(
      symbolName || fileName,
      "",
      "",
      chunkIdentifiers,
      content
    );

    chunks.push({
      chunkText: enrichedText,
      sourceKind: "code",
      lineStart: startLine,
      lineEnd: endLine,
      symbolName,
      symbolKind,
      language: language.toLowerCase(),
      identifiers: chunkIdentifiers,
    });

    if (start + maxLines >= lines.length) {
      break;
    }
  }

  return chunks;
}
