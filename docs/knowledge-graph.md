# Knowledge Graph & Vector Store

How an uploaded PDF becomes a provenance-tracked concept graph, and how two
institutions' material on the same topic is reconciled.

> Operational setup: [`deployment.md`](./deployment.md).
> Billing (unrelated): [`stripe-implementation.md`](./stripe-implementation.md).

---

## 1. The pipeline

```
upload (multipart)
      │
      ▼
┌─────────────────┐
│ extract         │  services/ai/extract.py — pypdf · pytesseract · python-docx
│                 │  returns text + a page map [{page, charStart, charEnd}]
└────────┬────────┘
         ▼
┌─────────────────┐
│ chunk           │  ~180 words, 30-word overlap, each chunk mapped to a page
└────────┬────────┘
         ▼
┌─────────────────┐
│ index           │  /kb/index → Chroma collection (kb-inst-<id> | kb-platform | kb-pool)
└────────┬────────┘
         ▼
┌─────────────────┐
│ graph           │  /kb/graph → Groq extracts concepts, each citing chunk indices
└────────┬────────┘
         ▼
┌─────────────────┐
│ persist         │  GraphNode + GraphEdge, carrying sources[{chunkId, page, snippet}]
└────────┬────────┘
         ▼
┌─────────────────┐
│ merge           │  exact → auto-merge · 0.60–0.90 → review queue · <0.60 → new node
└────────┬────────┘
         ▼
┌─────────────────┐
│ pool (opt-in)   │  shareState="pooled" → projected into the canonical pool
└─────────────────┘
```

Everything after `extract` runs in a background worker, so the upload request
returns `202` immediately and the document table polls until `ready`.

---

## 2. Scopes

Three scopes, one set of collections:

| Scope | `institutionId` | Chroma collection | Who sees it |
|---|---|---|---|
| Institution | the owning id | `kb-inst-<id>` | That institution's members |
| Platform | `null` | `kb-platform` | Admins |
| Pool | `null` | `kb-pool` | Admins; corroboration is public to admins only |

An institution's graph is **private by default**. Setting `shareState: "pooled"`
on a document projects its concepts into the pool, where nodes contributed by
different institutions collapse into one — that is what makes corroboration
countable. Private text stays private: the pool node records citations, and a
pooled document that is switched back to `private` stops contributing to future
merges but does not retract what it already contributed.

---

## 3. Data model

Five collections, in `apps/api/src/models/`:

| Model | Purpose | Key indexes |
|---|---|---|
| `KnowledgeDocument` | One ingested file: text, page map, status, sharing | `{institutionId, checksum}` unique · `{institutionId, status}` |
| `KnowledgeChunk` | A retrievable slice, mirrored into Chroma by `key` | `{documentId, order}` unique |
| `GraphNode` | A concept with accumulated `sources` | `{scope, institutionId, labelKey}` |
| `GraphEdge` | A typed relationship, recurrence folded into `weight` | `{scope, institutionId, from, to, relationKey}` unique |
| `GraphMergeCandidate` | An uncertain merge awaiting a human | `{aId, bId, scope}` unique |

### Provenance is the contract

```js
GraphNode.sources = [{
  chunkId,     // → KnowledgeChunk (page, char span, text)
  documentId,  // → KnowledgeDocument (title, filename)
  page,        // 1-based, or null when the format has no pages
  snippet,     // ≤400 chars of the actual source text
}]
```

A concept without a citation is dropped during persistence. This is deliberate:
if the console cannot show where a concept came from, the concept should not
exist.

### Document status

`queued → extracting → chunking → indexing → graphing → merging → ready`

A failure parks the document at `failed` with `job.error`. If `attempts <
maxAttempts` it returns to `queued` instead. `worker.js` also requeues anything
stuck in a working stage for longer than `KNOWLEDGE_STALE_MINUTES`, so a restart
mid-ingest self-heals.

---

## 4. Entity resolution

The interesting part. Two institutions uploading different automata notes must
end up with one "Finite Automaton" concept, not two.

### Pre-filter (free)

`merge.js` scores candidate pairs lexically before spending a model call:

- `jaccard` over significant tokens (stop-words removed)
- `editSimilarity` — normalised Levenshtein, tolerant of typos
- `containment` — "automata" ⊂ "finite automata", which Jaccard would punish

**Acronyms are special-cased.** "PDA" and "Pushdown Automaton" share no tokens
and almost no characters, so lexical scoring can never connect them — but they
are the same concept. Acronym labels get a floor of `0` and are admitted to
adjudication directly, with a reserved slot so they cannot be crowded out by
higher-scoring lexical matches. This matters because course material is full of
DFA/NFA/PDA/CFG.

### Adjudication (model)

Candidate pairs are batched — up to 20 per `/kb/adjudicate` call — and Groq
returns a 0–1 score with a `sameConcept` flag. Batching means cost scales with
batches, not pairs. If the model is unreachable, the lexical pre-score is used
instead (`method: "token"`) so ingestion never stalls on a provider.

### Thresholds

| Score | Outcome |
|---|---|
| ≥ `KNOWLEDGE_AUTO_MERGE` (0.90) | Merged automatically |
| `KNOWLEDGE_REVIEW_MERGE` (0.60) – 0.90 | Queued for human review |
| < 0.60 | Separate node |

An exact `labelKey` match merges with no model call at all.

### What merging does

`mergeNodes(survivor, loser)`:

1. Unions `documentIds`, `courseIds`, and `sources` (deduped by chunk).
2. Repoints every edge from/to the loser onto the survivor.
3. Folds any now-duplicate edges into one with summed `weight`.
4. Deletes self-loops the fold created.
5. Sets `loser.mergedInto = survivor._id` — a tombstone, never a hard delete.
6. Resolves any pending candidate that referenced the loser.

Read paths filter `mergedInto: null`, so a tombstoned node can never render.

---

## 5. AI service routes

Base `http://127.0.0.1:8001`, all requiring `X-AI-Key`.

| Method | Path | Groq quota | Purpose |
|---|---|---|---|
| GET | `/health` | no | `{ok, model, usage}` — also reachable without `X-AI-Key` |
| GET | `/status` | no | `{usage}` from the guard — also reachable without `X-AI-Key` |
| POST | `/extract` | no | File → `{title, text, kind, pages, blocks}` |
| POST | `/kb/index` | no | Upsert chunks into a Chroma collection |
| POST | `/kb/query` | no | Cosine search → `{results:[{id,text,metadata,score}]}` |
| POST | `/kb/delete` | no | Remove vectors by id |
| POST | `/kb/graph` | **yes** | Chunks → sourced concept graph |
| POST | `/kb/adjudicate` | **yes** | Pair batch → similarity scores |

`/kb/index`, `/kb/query` and `/kb/delete` are embedding-only and consume no model
budget, matching the existing `/extract` precedent.

The legacy `/index`, `/generate` and `/graph` routes are untouched and still
serve the course editor.

The voice assistant lives in the same service and shares this guard, which is why
its per-turn cost matters here:

| Method | Path | Groq quota | Purpose |
|---|---|---|---|
| GET | `/speech/status` | no | Whether Whisper and Piper are available |
| POST | `/speech/transcribe` | no | Audio → a validated transcript (422 if unusable) |
| POST | `/speech/synthesize` | no | Text → WAV from the local Piper voice |
| POST | `/assistant/chat` | **yes** | One turn, grounded in a course when `courseId` is given; `pace=False` |

### Budget arithmetic

`guard.py` caps at 20 calls/min, 500 requests/day and 600k tokens/day,
service-wide. One document costs:

- ~1 `/kb/graph` call per 12 chunks (`KNOWLEDGE_GRAPH_BATCH`)
- ~1 `/kb/adjudicate` call per document (batched)

So roughly 2 calls per document, or ~200 documents/day at the default budget.
That is the real constraint on ingest throughput, and it is why the review queue
exists: an ambiguous pair costs one batched call, not one call per pair.

---

## 6. API routes

### Institution — `/api/institutions/knowledge`

Inherits `requireAuth → resolveAccount → attachEntitlements` from the parent
router. Mutations additionally require `owner` or `admin` institution role.

| Method | Path | Purpose |
|---|---|---|
| POST | `/documents` | Upload (multipart, ≤25 MB) → `202` |
| GET | `/documents` | List with status and counts |
| GET | `/documents/:id` | Document + chunks + its nodes |
| PATCH | `/documents/:id` | `{title, courseId, shareState}` |
| DELETE | `/documents/:id` | Delete document, chunks, exclusive nodes, vectors |
| POST | `/documents/:id/reingest` | Requeue |
| GET | `/graph` | `?courseId=&documentId=&limit=` |
| GET | `/nodes/:id` | Concept + provenance + neighbours |
| GET | `/edges` | Flat edge list, capped at 2000 |
| GET | `/search` | `?q=` → vector search |
| GET | `/merge-candidates` | Review queue |
| POST | `/merge-candidates/:id/merge` | Accept |
| POST | `/merge-candidates/:id/reject` | Reject |
| GET | `/stats` | Counts |

### Admin — `/api/admin/knowledge`

Same shape, plus `/pool`, `/pool/nodes/:id`, `/corroboration`, and a
cross-tenant `/documents` that reports each document's institution. Platform
uploads have `institutionId: null` and are pooled by default.

### Deduplication

`checksum` is the SHA-256 of the original bytes and is unique per institution.
Re-uploading an identical file returns the **existing** document with
`duplicate: true` rather than creating a second one — which would otherwise
produce a duplicate set of concepts.

---

## 7. Console

Two pages, both matching the existing console conventions (bare fragment, shell
supplies padding, square panels, `role="alert"` inline errors):

- `/institution/knowledge` — Documents · Graph · Search · Review queue
- `/admin/knowledge` — Documents · Shared pool · Corroboration · Review queue

### The graph canvas

There is no graph library in this project, so `GraphCanvas.jsx` renders SVG from
a hand-rolled Fruchterman–Reingold simulation:

- **Deterministic.** Seeded from a hash of each node id; the same data always
  produces the same layout. No `Math.random`, no animation loop.
- **450 ticks, then a hard separation pass.** Repulsion alone converges to a soft
  equilibrium that still permits overlapping nodes and unreadable labels, so a
  minimum centre-to-centre distance of 34px is enforced each tick.
- **Bounded.** Positions are clamped to the viewBox; a weak gravity term keeps
  disconnected islands on screen.
- Node radius scales with citation count; the selected node turns solid accent
  and unrelated nodes dim.

Reduced motion needs no special handling because nothing animates.

### The explainability surface

Selecting a node opens a panel showing, for every citation: document title, page
(or "text" for formats without pages), and the source excerpt. This is the whole
"explainable AI" requirement — the model proposes a concept, and the console
shows exactly which sentence on which page justified it.

---

## 8. Configuration

```bash
# apps/api/.env
KNOWLEDGE_POLL_SECONDS=20
KNOWLEDGE_MAX_UPLOAD_MB=25
KNOWLEDGE_AUTO_MERGE=0.9
KNOWLEDGE_REVIEW_MERGE=0.6
KNOWLEDGE_MAX_CHUNKS=400
KNOWLEDGE_GRAPH_BATCH=12
KNOWLEDGE_STALE_MINUTES=10
AI_SERVICE_URL=http://127.0.0.1:8001
AI_SERVICE_KEY=<shared secret>

# services/ai/.env
AI_MAX_EXTRACT_CHARS=200000
```

`AI_MAX_EXTRACT_CHARS` replaced a hard-coded 20 000-character cap in
`extract.py`. The old value meant a 200-page PDF was silently truncated to its
first ~20 pages; the new default keeps whole books, and `KNOWLEDGE_MAX_CHUNKS`
bounds cost instead.

---

## 9. Known limits

1. **Original bytes are not stored.** Text is the durable artifact; the uploaded
   file is discarded after extraction. Re-extraction is possible only from the
   stored text. Storing originals would need `resource_type: 'raw'` in
   `cloudinary.js` and is not implemented.
2. **Vectors live on the AI host's disk** at `services/ai/data/chroma`, which is
   gitignored. Rebuilding the VM loses the index; documents must be re-ingested.
   The Mongo records survive, so nothing is lost except the vectors.
3. **Production Mongo is self-hosted** (`docs/deployment.md`), so Atlas Vector
   Search is unavailable. All similarity stays in Chroma. Do not add
   `$vectorSearch` — it will fail on the VM.
4. **Page numbers are only real for PDFs.** DOCX and plain text report page 1 or
   `null`, and the UI says "text" rather than inventing a page.
5. **One worker per process.** Claims are atomic via `findOneAndUpdate`, so
   multiple instances are safe, but a restart mid-ingest relies on the stale
   requeue rather than a real queue.
6. **`express.json` is still 10 kB.** Ingestion is multipart in, metadata out.
   No new JSON route carries extracted text, deliberately.
7. **The legacy per-course graph still exists.** `Course.knowledgeGraph` and the
   `/ai/graph` button are untouched. Migrating those into the new collections
   would be a separate change.
8. **Admin knowledge routes are narrower than the institution ones.** The admin
   router has no `/graph`, `/nodes/:id` or `/edges`; it reads the pool through
   `/pool` and `/pool/nodes/:id`, and adds `/search` and `/stats`. That is
   intentional — an operator reads the canonical pool, not a tenant's graph.

---

## 10. Verifying an install

```bash
# 1. Service is up and the KB routes exist
curl -s localhost:8001/health

# 2. Extraction returns a page map
curl -s -H "X-AI-Key: $KEY" -F "file=@automata.pdf" localhost:8001/extract \
  | jq '{kind, pages, blocks: (.blocks|length)}'

# 3. Chunks round-trip through the vector store
curl -s -H "X-AI-Key: $KEY" -H 'content-type: application/json' \
  -d '{"collection":"kb-test","documents":[{"id":"c1","text":"A finite automaton is a 5-tuple"}]}' \
  localhost:8001/kb/index

curl -s -H "X-AI-Key: $KEY" -H 'content-type: application/json' \
  -d '{"collection":"kb-test","query":"what is a finite automaton"}' \
  localhost:8001/kb/query | jq '.results[0]'

# 4. Graph nodes carry sources
curl -s -H "X-AI-Key: $KEY" -H 'content-type: application/json' \
  -d '{"brief":{"title":"Automata"},"chunks":[{"id":"c1","text":"…","page":12}]}' \
  localhost:8001/kb/graph | jq '.knowledgeGraph.nodes[0]'
```

End-to-end, in the UI:

1. Upload a PDF as an institution owner → status reaches `ready`.
2. Open **Graph**, click a concept → the panel shows document, page and excerpt.
3. Upload a second PDF on the same topic → near-duplicates either merge or land in
   **Review queue**.
4. Mark both `pooled` → the admin **Corroboration** tab counts two institutions.
5. Re-upload the first file → returns the existing document, no duplicate nodes.
