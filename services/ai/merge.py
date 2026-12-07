"""Batch adjudication of candidate concept merges.

`score_pairs(llm, pairs)` takes `{a: {label, summary}, b: {label, summary}}` and
returns `{scores: [{index, score, sameConcept}]}`.

**One model call per batch of up to 20 pairs**, so cost scales with batches rather
than with pairs. That is what makes it viable to adjudicate ten candidates for
every ingested concept.

Judgement rules given to the model, because they are the ones a lexical score
cannot express:

* an abbreviation and its expansion are the same concept
* a plural and a singular are the same concept
* a broader and a narrower term are **not** the same concept

Callers must match on `index`, not position: a pair the model skipped is omitted
from the response, so the list can be shorter than the input. A malformed score is
dropped and clamped scores stay in 0..1; `sameConcept` defaults to
`score >= 0.9` when the model does not supply it.
"""

SYSTEM = (
    'You are Fablet, an academic taxonomist. You decide whether two concept labels '
    'extracted from different course materials refer to the same concept.'
)

MAX_PAIRS = 20


def _clamp(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return round(min(1.0, max(0.0, number)), 4)


def score_pairs(llm, pairs):
    """Batch-adjudicate candidate merges.

    Pairs arrive as `{ a: { label, summary }, b: { label, summary } }`. One model
    call handles the whole batch, so cost scales with batches rather than pairs.
    Returns `{ scores: [{ index, score, sameConcept }] }` aligned to input order.
    """
    if not pairs:
        return {'scores': []}

    batch = pairs[:MAX_PAIRS]
    rendered = []
    for index, pair in enumerate(batch):
        left = pair.get('a') or {}
        right = pair.get('b') or {}
        rendered.append(
            f'[{index}] A: "{left.get("label", "")}" — {left.get("summary", "") or "(no summary)"}\n'
            f'     B: "{right.get("label", "")}" — {right.get("summary", "") or "(no summary)"}'
        )

    user = '\n\n'.join(
        [
            'For each pair below, decide whether both labels name the SAME concept '
            'in an academic course.',
            '\n\n'.join(rendered),
            'Respond with JSON only, shaped exactly like:',
            '{ "scores": [{ "index": 0, "score": 0.0, "sameConcept": false }] }',
            'score is 0.0 (unrelated) to 1.0 (identical concept). '
            'An abbreviation and its expansion are the same concept. '
            'A plural and a singular are the same concept. '
            'A broader and a narrower term are NOT the same concept.',
        ]
    )

    parsed = llm.chat_json(SYSTEM, user, temperature=0, max_tokens=1400)
    raw = parsed.get('scores') if isinstance(parsed, dict) else None
    if not isinstance(raw, list):
        return {'scores': []}

    by_index = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            index = int(item.get('index'))
        except (TypeError, ValueError):
            continue
        if not 0 <= index < len(batch):
            continue
        score = _clamp(item.get('score'))
        if score is None:
            continue
        by_index[index] = {
            'index': index,
            'score': score,
            'sameConcept': bool(item.get('sameConcept', score >= 0.9)),
        }

    return {'scores': [by_index[index] for index in sorted(by_index)]}
