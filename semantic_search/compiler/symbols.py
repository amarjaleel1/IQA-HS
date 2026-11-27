"""Vocabulary of the query language (kept identical to frontend/src/lib/compiler)."""

ACTIONS = frozenset({"find", "show", "search", "locate", "get", "list", "fetch"})

TARGETS = {
    "function": "function",
    "functions": "function",
    "method": "function",
    "methods": "function",
    "class": "class",
    "classes": "class",
    "code": "code",
    "file": "file",
    "files": "file",
    "document": "document",
    "documents": "document",
    "doc": "document",
    "docs": "document",
    "note": "document",
    "notes": "document",
    "paper": "document",
    "papers": "document",
}

LANGUAGES = {
    "python": "python",
    "py": "python",
    "javascript": "javascript",
    "js": "javascript",
    "java": "java",
    "typescript": "typescript",
    "ts": "typescript",
}

RELATIONS = frozenset(
    {"that", "which", "where", "with", "about", "for", "on", "in", "related", "to", "regarding", "containing"}
)

LIMIT_WORDS = frozenset({"limit", "top", "first"})

FIELD_ALIASES = {
    "lang": "language",
    "language": "language",
    "kind": "kind",
    "type": "type",
    "ext": "type",
    "symbol": "symbol",
}

FIELD_VALUES = {
    "kind": ("code", "document"),
    "language": ("python", "javascript", "java", "typescript"),
    "symbol": ("function", "class"),
    "type": ("pdf", "docx", "txt", "py", "js", "jsx", "ts", "tsx", "java"),
}

DOCUMENT_TYPES = frozenset({"pdf", "docx", "txt"})
TYPE_LANGUAGE = {
    "py": "python",
    "js": "javascript",
    "jsx": "javascript",
    "ts": "typescript",
    "tsx": "typescript",
    "java": "java",
}

DEFAULT_LIMIT = 10
MAX_LIMIT = 100
DEFAULT_RRF_K = 60
