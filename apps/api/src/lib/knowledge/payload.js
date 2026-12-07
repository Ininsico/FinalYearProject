/**
 * @file Response shapes for the knowledge console.
 *
 * @remarks
 * One rule: **the console never receives a raw document.** Extraction stores
 * whole documents, including up to 200 000 characters of text; a list of twenty
 * would be unusable on a wire and unreasonable in a browser.
 *
 * So every serializer here takes the document and decides what a client needs:
 *
 * - `serializeDocument` omits `text` and `blocks` unless `includeText` is set,
 *   which only the detail route does
 * - `serializeChunk` returns the chunk a citation links to, with its page
 * - `serializeNode` returns a concept and its evidence **count**, not the
 *   evidence itself — that is `nodeWithProvenance`'s job
 * - dates are normalised to ISO strings, because Mongo hands back `Date` objects
 *   and a console that formats one inconsistently is a bug report
 */

const iso = (value) => (value ? new Date(value).toISOString() : null)

export function serializeDocument(document, { includeText = false } = {}) {
  if (!document) return null
  const obj = document.toObject ? document.toObject() : document

  return {
    id: String(obj._id),
    title: obj.title,
    filename: obj.filename,
    mimeType: obj.mimeType,
    sizeBytes: obj.sizeBytes,
    kind: obj.kind,
    charCount: obj.charCount,
    pageCount: obj.pageCount,
    status: obj.status,
    shareState: obj.shareState,
    attempts: obj.attempts,
    maxAttempts: obj.maxAttempts,
    chunkCount: obj.chunkCount,
    nodeCount: obj.nodeCount,
    edgeCount: obj.edgeCount,
    institutionId: obj.institutionId ? String(obj.institutionId) : null,
    courseId: obj.courseId ? String(obj.courseId) : null,
    storage: obj.storage ?? { provider: 'none', url: null, publicId: null },
    job: {
      stage: obj.job?.stage ?? null,
      startedAt: iso(obj.job?.startedAt),
      finishedAt: iso(obj.job?.finishedAt),
      error: obj.job?.error ?? null,
    },
    createdAt: iso(obj.createdAt),
    updatedAt: iso(obj.updatedAt),
    ...(includeText ? { text: obj.text ?? '', blocks: obj.blocks ?? [] } : {}),
  }
}

export function serializeNode(node) {
  if (!node) return null
  const obj = node.toObject ? node.toObject() : node
  return {
    id: String(obj._id),
    label: obj.label,
    summary: obj.summary ?? '',
    sourceCount: obj.sources?.length ?? 0,
    documentIds: (obj.documentIds ?? []).map((id) => String(id)),
    canonicalId: obj.canonicalId ? String(obj.canonicalId) : null,
  }
}

export function serializeEdge(edge) {
  const obj = edge.toObject ? edge.toObject() : edge
  return {
    id: String(obj._id),
    from: String(obj.from),
    to: String(obj.to),
    relation: obj.relation,
    weight: obj.weight ?? 1,
  }
}

export function serializeCandidate(candidate) {
  if (!candidate) return null
  const obj = candidate.toObject ? candidate.toObject() : candidate
  return {
    id: String(obj._id),
    aId: String(obj.aId),
    bId: String(obj.bId),
    aLabel: obj.aLabel,
    bLabel: obj.bLabel,
    score: obj.score,
    method: obj.method,
    status: obj.status,
    reviewedAt: iso(obj.reviewedAt),
    createdAt: iso(obj.createdAt),
  }
}

export function serializeChunk(chunk) {
  const obj = chunk.toObject ? chunk.toObject() : chunk
  return {
    id: String(obj._id),
    key: obj.key,
    order: obj.order,
    page: obj.page ?? null,
    charStart: obj.charStart,
    charEnd: obj.charEnd,
    text: obj.text,
  }
}
