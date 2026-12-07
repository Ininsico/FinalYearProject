"""Generic Chroma store for the knowledge-base pipeline.

Unlike `rag.py`, which owns one collection per course for lesson generation, this
takes an explicit collection name so a caller can address an institution corpus,
the platform corpus and the shared pool with the same code:

    kb-inst-<institutionId>    one tenant's private material
    kb-platform                platform material
    kb-pool                    the cross-institution canonical pool

Chunking is 180 words with a 30-word overlap, and every window is mapped back to
the character span and page it came from, so a graph node can cite a page. The
overlap exists because a concept split across a boundary should still be
retrievable from both sides; `rag.py` deliberately does not overlap.

Upsert is read-modify-replace: existing ids are deleted before the new text is
added, so re-ingesting a document cannot leave two versions of the same chunk.

Caveat: `chunk()` locates a window with `text.find(window[0])`, the *first*
occurrence of its first word. With repeated common words the reported `charStart`
can point earlier than the true span, which makes the cited page coarser than it
strictly should be. It never points outside the document.
"""

import hashlib
import os

import chromadb

from extract import page_for

# Chunking tuned for retrieval: long enough to hold a definition, with a small
# overlap so a concept split across a boundary is still retrievable from both
# sides.
WORDS_PER_CHUNK = 180
OVERLAP_WORDS = 30


class KbStore:
    """Generic Chroma store for the knowledge-base pipeline.

    Unlike `RAG` (one collection per course for lesson generation), this takes an
    explicit collection name so a caller can address an institution corpus, the
    platform corpus, and the shared pool with the same code.
    """

    def __init__(self, path):
        os.makedirs(path, exist_ok=True)
        self.client = chromadb.PersistentClient(path=path)

    def _collection(self, name):
        return self.client.get_or_create_collection(
            name=str(name), metadata={'hnsw:space': 'cosine'}
        )

    @staticmethod
    def chunk(text, blocks=None, words_per_chunk=WORDS_PER_CHUNK, overlap=OVERLAP_WORDS):
        """Split into overlapping word windows and map each window back to the
        character span and page it came from, so graph nodes can cite a page."""
        words = str(text or '').split()
        if not words:
            return []

        chunks = []
        step = max(1, words_per_chunk - overlap)

        for index, start in enumerate(range(0, len(words), step)):
            window = words[start : start + words_per_chunk]
            if not window:
                continue

            body = ' '.join(window)
            char_start = text.find(window[0])
            if char_start < 0:
                char_start = 0
            char_end = min(len(text), char_start + len(body))

            chunks.append(
                {
                    'order': index,
                    'text': body,
                    'charStart': char_start,
                    'charEnd': char_end,
                    'page': page_for(blocks or [], char_start),
                }
            )

            if start + words_per_chunk >= len(words):
                break

        return chunks

    @staticmethod
    def chunk_key(document_id, order):
        return hashlib.sha1(f'{document_id}|{order}'.encode('utf-8')).hexdigest()[:24]

    def upsert(self, collection, documents):
        """Replace the given ids. Documents are `{ id, text, metadata }`."""
        if not documents:
            return 0

        target = self._collection(collection)
        ids = [str(doc['id']) for doc in documents]

        existing = target.get(ids=ids)
        if existing.get('ids'):
            target.delete(ids=existing['ids'])

        target.add(
            ids=ids,
            documents=[str(doc.get('text', '')) for doc in documents],
            metadatas=[doc.get('metadata') or {} for doc in documents],
        )
        return len(documents)

    def query(self, collection, text, k=8):
        target = self._collection(collection)
        total = target.count()
        if total == 0:
            return []

        result = target.query(query_texts=[str(text or '')], n_results=min(int(k), total))
        ids = (result.get('ids') or [[]])[0]
        documents = (result.get('documents') or [[]])[0]
        metadatas = (result.get('metadatas') or [[]])[0]
        distances = (result.get('distances') or [[]])[0]

        results = []
        for offset, chunk_id in enumerate(ids):
            meta = metadatas[offset] if offset < len(metadatas) else {}
            distance = distances[offset] if offset < len(distances) else None
            results.append(
                {
                    'id': chunk_id,
                    'text': documents[offset] if offset < len(documents) else '',
                    'metadata': meta or {},
                    # Cosine distance → similarity, clamped so the API never
                    # reports a nonsensical negative score.
                    'score': round(max(0.0, 1.0 - float(distance)), 4) if distance is not None else None,
                }
            )
        return results

    def delete(self, collection, ids=None):
        if ids is not None and not ids:
            return 0
        target = self._collection(collection)
        if ids is None:
            existing = target.get(limit=100000)
            target.delete(ids=existing.get('ids') or [])
            return len(existing.get('ids') or [])
        target.delete(ids=[str(item) for item in ids])
        return len(ids)

    def count(self, collection):
        return self._collection(collection).count()
