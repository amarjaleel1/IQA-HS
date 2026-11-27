/**
 * Convert a small subset of Markdown (headings, bold, links) to HTML, escaping user input first.
 */
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function markdownToHtml(markdown) {
  return escapeHtml(markdown)
    .split("\n")
    .map((line) => {
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) return `<h${heading[1].length}>${heading[2]}</h${heading[1].length}>`;
      return `<p>${line
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/\[(.+?)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>')}</p>`;
    })
    .join("\n");
}
