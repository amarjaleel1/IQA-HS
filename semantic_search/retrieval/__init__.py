from typing import TYPE_CHECKING

__all__ = [
    "HybridSearchEngine",
    "LocalSearchIndex",
    "SearchResult",
    "SentenceTransformerEmbedder",
]

if TYPE_CHECKING:  # pragma: no cover
    from .embeddings import SentenceTransformerEmbedder
    from .engine import HybridSearchEngine, SearchResult
    from .local_index import LocalSearchIndex


def __getattr__(name: str):
    # Lazy exports so importing the package does not require numpy/FAISS until a
    # retrieval class is actually used.
    if name == "SentenceTransformerEmbedder":
        from .embeddings import SentenceTransformerEmbedder

        return SentenceTransformerEmbedder
    if name in {"HybridSearchEngine", "SearchResult"}:
        from . import engine

        return getattr(engine, name)
    if name == "LocalSearchIndex":
        from .local_index import LocalSearchIndex

        return LocalSearchIndex
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
