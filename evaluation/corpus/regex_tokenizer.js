/**
 * Split text into lower-case word tokens for a search index, dropping stop words.
 */
const STOP_WORDS = new Set(["the", "a", "an", "of", "and", "to", "in"]);

export function tokenizeText(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !STOP_WORDS.has(w));
}
