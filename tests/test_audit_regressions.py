"""Regression tests for PY-03, PY-04, PY-05 and the FAISS rebuild finding (AUDIT_REMEDIATION.md).

Requires the optional dependencies from requirements.txt (python-docx, numpy, faiss-cpu).
"""

import tempfile
import unittest
import zipfile
from pathlib import Path

import numpy as np
from docx import Document

from semantic_search.compiler import compile_query
from semantic_search.processing.chunking import chunk_documents
from semantic_search.processing.documents import extract_document
from semantic_search.processing.errors import ProcessingError
from semantic_search.processing.models import SearchChunk
from semantic_search.retrieval.local_index import LocalSearchIndex, build_fts_query


class ChunkIdRegressionTests(unittest.TestCase):
    """PY-03: identical text in two DOCX sections produced the same chunk_id."""

    def test_chunk_ids_are_unique_across_sections(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "repeated.docx"
            document = Document()
            body = " ".join(f"w{i}" for i in range(300))
            for heading in ("Intro", "Usage"):
                document.add_heading(heading, 1)
                document.add_paragraph(body)
            for heading in ("Example", "Example"):
                document.add_heading(heading, 1)
                document.add_paragraph("identical body")
            document.save(path)

            chunks = chunk_documents(extract_document(path))
            self.assertEqual(len(chunks), len({chunk.chunk_id for chunk in chunks}))

    def test_chunk_ids_are_stable_between_runs(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "notes.txt"
            path.write_text("alpha beta\n\ngamma delta", encoding="utf-8")
            first = [c.chunk_id for c in chunk_documents(extract_document(path))]
            second = [c.chunk_id for c in chunk_documents(extract_document(path))]
            self.assertEqual(first, second)


class PhraseSearchRegressionTests(unittest.TestCase):
    """PY-04: quoted phrases were split into OR-ed single terms."""

    def test_fts_query_keeps_compiled_phrase(self) -> None:
        lexical = compile_query('find notes about "neural networks"').optimized_ir.lexical_query
        self.assertEqual(build_fts_query(lexical), '"neural networks"')

    def test_phrase_matches_only_adjacent_words(self) -> None:
        index = LocalSearchIndex(":memory:")
        self.addCleanup(index.close)

        def chunk(chunk_id: str, text: str) -> SearchChunk:
            return SearchChunk(
                chunk_id=chunk_id,
                content_kind="document",
                source_type="txt",
                file_path="/x.txt",
                text_content=text,
                display_content=text,
            )

        index.add_chunks(
            [chunk("a", "neural networks are fun"), chunk("b", "networks of neural cells")],
            np.ones((2, 3), dtype=np.float32),
        )
        lexical = compile_query('find notes about "neural networks"').optimized_ir.lexical_query
        hits = index.lexical_search(lexical, {}, 10)
        self.assertEqual([hit.chunk.chunk_id for hit in hits], ["a"])


class DocxRobustnessRegressionTests(unittest.TestCase):
    """PY-05: corrupt DOCX crashed with BadZipFile/KeyError; merged cells repeated."""

    def test_non_zip_docx_raises_processing_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "bad.docx"
            path.write_bytes(b"not a zip archive")
            with self.assertRaises(ProcessingError):
                extract_document(path)

    def test_zip_without_document_part_raises_processing_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "empty.docx"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("unrelated.txt", "x")
            with self.assertRaises(ProcessingError):
                extract_document(path)

    def test_merged_table_cell_text_appears_once(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "table.docx"
            document = Document()
            table = document.add_table(rows=1, cols=3)
            merged = table.cell(0, 0).merge(table.cell(0, 1))
            merged.text = "merged"
            table.cell(0, 2).text = "last"
            document.save(path)
            rows = [block.display_text for block in extract_document(path)]
            self.assertEqual(rows, ["merged | last"])


class BulkIndexRebuildTests(unittest.TestCase):
    """Indexing F files rebuilt the FAISS index after every file (O(F^2))."""

    def test_bulk_defers_rebuild_to_one(self) -> None:
        index = LocalSearchIndex(":memory:")
        self.addCleanup(index.close)
        rebuilds = 0
        original = index.vector_index.rebuild

        def counting_rebuild(*args, **kwargs):
            nonlocal rebuilds
            rebuilds += 1
            return original(*args, **kwargs)

        index.vector_index.rebuild = counting_rebuild
        with index.bulk():
            for n in range(5):
                path = f"/f{n}.txt"
                index.replace_file_chunks(
                    path,
                    [
                        SearchChunk(
                            chunk_id=f"c{n}",
                            content_kind="document",
                            source_type="txt",
                            file_path=path,
                            text_content=f"text {n}",
                            display_content=f"text {n}",
                        )
                    ],
                    np.ones((1, 3), dtype=np.float32),
                )
            self.assertEqual(rebuilds, 0)
        self.assertEqual(rebuilds, 1)
        self.assertEqual(index.vector_index.size, 5)


if __name__ == "__main__":
    unittest.main()
