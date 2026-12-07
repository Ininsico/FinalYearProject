"""Concept graph with per-node citations, and no node identity.

`extract_graph_sourced(llm, brief, chunks)` returns
`{nodes: [{label, summary, sources: [int]}], edges: [{from: int, to: int, relation}]}`.

What makes this different from `graph.py` is the point of the module:

* **Every node must cite at least one source index, or it is dropped.** The index
  refers to a position in `chunks`, so the backend can resolve it to the exact
  chunk, document and page that justified the concept. A concept the model cannot
  ground in the material does not survive.
* **Node identity is not assigned here.** Edges reference nodes by integer index,
  not by id or label. The Node backend owns identity, so the same concept can be
  merged across documents and institutions; assigning an id here would fork that
  decision in two places.

Limits: 40 nodes, 80 edges, labels 120 chars, summaries 400, relations 80. Source
indices are coerced to `int` and kept only when in range and not already present.
Empty `chunks` returns an empty graph **without calling the model**, so a request
with nothing to extract costs nothing.
"""

SYSTEM = (
    'You are Fablet, an academic knowledge engineer. You extract precise concept '
    'graphs from educational source material and cite the evidence for every node.'
)

MAX_NODES = 40
MAX_EDGES = 80
MAX_LABEL = 120
MAX_SUMMARY = 400
MAX_RELATION = 80


def _context(chunks, max_chars=14000):
    """Render chunks with a stable index so the model can cite them by number."""
    lines = []
    for index, chunk in enumerate(chunks):
        page = chunk.get('page')
        where = f' (page {page})' if page else ''
        lines.append(f'[{index}]{where}\n{chunk.get("text", "")}')
    return '\n\n'.join(lines)[:max_chars]


def extract_graph_sourced(llm, brief, chunks):
    """Ask the model for a concept graph whose nodes cite the chunks they came from.

    Returns `{ nodes: [{ label, summary, sources: [int] }], edges: [...] }`.
    Node identity is deliberately NOT assigned here — the Node backend owns it so
    the same concept can be merged across documents and institutions.
    """
    if not chunks:
        return {'nodes': [], 'edges': []}

    title = str(brief.get('title', '') or '')
    subject = str(brief.get('subject', '') or '')
    context = _context(chunks)

    user = '\n\n'.join(
        part
        for part in [
            f'Title: {title}\nSubject: {subject}' if title or subject else '',
            f'Source excerpts:\n{context}',
            'Extract a knowledge graph of the key concepts in these excerpts.',
            'Respond with JSON only, shaped exactly like:',
            '{ "nodes": [{ "label": "Concept", "summary": "one sentence", '
            '"sources": [0, 3] }], '
            '"edges": [{ "from": "Concept", "to": "Concept", "relation": "relates to" }] }',
            'Every node must cite at least one source index in "sources". '
            'Use only indices that appear in the excerpts above.',
            f'Use between 6 and {MAX_NODES} nodes and only reference node labels that exist in nodes.',
        ]
        if part
    )

    parsed = llm.chat_json(SYSTEM, user, temperature=0.2, max_tokens=2500)
    if not isinstance(parsed, dict):
        return {'nodes': [], 'edges': []}

    nodes = []
    for raw in parsed.get('nodes') or []:
        label = str(raw.get('label', '')).strip()[:MAX_LABEL]
        if not label:
            continue

        sources = []
        for item in raw.get('sources') or []:
            try:
                index = int(item)
            except (TypeError, ValueError):
                continue
            if 0 <= index < len(chunks) and index not in sources:
                sources.append(index)

        if not sources:
            continue

        nodes.append(
            {
                'label': label,
                'summary': str(raw.get('summary', '')).strip()[:MAX_SUMMARY],
                'sources': sources,
            }
        )
    nodes = nodes[:MAX_NODES]

    label_to_index = {node['label'].lower(): index for index, node in enumerate(nodes)}
    edges = []
    for raw in parsed.get('edges') or []:
        source = label_to_index.get(str(raw.get('from', '')).strip().lower())
        target = label_to_index.get(str(raw.get('to', '')).strip().lower())
        if source is None or target is None or source == target:
            continue
        edges.append(
            {
                'from': source,
                'to': target,
                'relation': str(raw.get('relation', 'relates to')).strip()[:MAX_RELATION]
                or 'relates to',
            }
        )

    return {'nodes': nodes, 'edges': edges[:MAX_EDGES]}
