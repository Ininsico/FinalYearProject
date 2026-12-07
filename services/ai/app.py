"""Fablet AI service — the only process that talks to a model.

Flask, bound to `127.0.0.1:8001`. Every route here is called by the Node API and
nothing else; the browser never holds a model key.

Import order matters and is marked with `# noqa: E402`: the module defines
`BASE_DIR`, loads `.env` from it, and only then imports the local modules that
read environment variables at import time. Moving an import above `load_dotenv`
silently hands those modules an unconfigured environment.

Route map
---------
GET  /health            Liveness, the active model, and the guard's usage snapshot.
GET  /status            Just the usage snapshot.
POST /index             Chunk and embed one course into its own Chroma collection.
POST /generate          Course description, lesson content, or quiz questions.
POST /graph             Concept graph for a whole course (legacy, unsourced).
POST /extract           PDF / DOCX / image OCR / text  ->  text plus a page map.
POST /kb/index          Upsert documents into a named collection.
POST /kb/query          Similarity search in a named collection.
POST /kb/delete         Remove ids from a named collection (or all of them).
POST /kb/graph          Concept graph with per-node source indices.
POST /kb/adjudicate     Score pairs of concepts for "same concept".
GET  /speech/status     Whether Whisper and Piper are available.
POST /speech/transcribe Audio  ->  a validated transcript.
POST /speech/synthesize Text   ->  WAV from the local Piper voice.
POST /assistant/chat    One conversational turn, grounded in a course if given.

Design notes
------------
* Two vector stores share one Chroma directory. `RAG` owns `course-<id>`
  collections for lesson generation; `KbStore` takes caller-supplied names so
  an institution corpus, the platform corpus and the shared pool use the same
  machinery. They are not interchangeable — see `kb.py`.
* Two graph extractors with different contracts. `graph.py` owns node identity
  (`n1`, `n2`, …); `graph_source.py` deliberately does not, and returns integer
  source indices instead so the backend can merge the same concept across
  documents and tenants.
* Everything on the read side degrades. Assistant retrieval failure is logged and
  the turn continues ungrounded; an unusable transcript answers 422 rather than
  being passed to the chat model. A missing `speech` module is stubbed at import
  so an optional voice dependency can never take the course pipeline down.
* All limits are enforced twice: in the prompt, and again on the way out. The
  caps described in this file are caps on the *returned* shape.

Error vocabulary: 400 validation or extraction, 401 missing `X-AI-Key`, 413
oversize upload, 422 unusable transcript, 429 guard budget, 502 provider or parse
failure, 503 unconfigured or unavailable.
"""

import os

from dotenv import load_dotenv
from flask import Flask, jsonify, request

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, '.env'))

from guard import Guard, GuardError  # noqa: E402
from llm import LLM, LLMError  # noqa: E402
from rag import RAG  # noqa: E402
from graph import extract_graph  # noqa: E402
from graph_source import extract_graph_sourced  # noqa: E402
from merge import score_pairs  # noqa: E402
from kb import KbStore  # noqa: E402
from extract import extract, ExtractError  # noqa: E402

# Speech is optional: piper-tts may not be installed yet, and Groq may be
# unconfigured. Import lazily so a missing voice model never stops the service,
# which would take the whole course pipeline down with it.
try:  # noqa: SIM105
    import speech  # noqa: E402
except Exception as _speech_error:  # noqa: BLE001
    print(f'[speech] disabled: {_speech_error}', flush=True)

    class _SpeechStub:
        class SpeechError(Exception):
            def __init__(self, message, status=503):
                super().__init__(message)
                self.status = status

        @staticmethod
        def status():
            return {'stt': {'configured': False}, 'tts': {'configured': False}, 'error': str(_speech_error)}

        @staticmethod
        def transcribe(*_args, **_kwargs):
            raise _SpeechStub.SpeechError('Speech recognition is not available on this server', 503)

        @staticmethod
        def synthesize(*_args, **_kwargs):
            raise _SpeechStub.SpeechError('Text-to-speech is not available on this server', 503)

    speech = _SpeechStub

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 21 * 1024 * 1024

guard = Guard()
llm = LLM(guard)
rag = RAG(os.path.join(BASE_DIR, 'data', 'chroma'))
kb = KbStore(os.path.join(BASE_DIR, 'data', 'chroma'))

SERVICE_KEY = os.environ.get('AI_SERVICE_KEY', '').strip()

SYSTEM_AUTHOR = (
    'You are Fablet, an academic course author. You write clear, accurate, '
    'well-structured educational content grounded strictly in the provided course material.'
)


def error(message, status):
    return jsonify({'error': message}), status


@app.before_request
def check_service_key():
    if request.path in ('/health', '/status'):
        return None
    if SERVICE_KEY and request.headers.get('X-AI-Key') != SERVICE_KEY:
        return error('Unauthorized', 401)
    return None


@app.get('/health')
def health():
    return jsonify(
        {
            'ok': True,
            'model': llm.primary_model,
            'usage': guard.snapshot(),
        }
    )


@app.get('/status')
def status():
    return jsonify({'usage': guard.snapshot()})


@app.post('/index')
def index_course():
    try:
        body = request.get_json(force=True) or {}
        course_id = str(body.get('courseId') or '').strip()
        if not course_id:
            return error('courseId is required', 400)
        count = rag.ensure_indexed(
            course_id,
            body.get('sources') or [],
            body.get('description') or '',
            body.get('lessons') or [],
        )
        return jsonify({'indexed': count, 'vectors': rag.count(course_id)})
    except GuardError as exc:
        return error(str(exc), exc.status)


@app.post('/generate')
def generate():
    try:
        body = request.get_json(force=True) or {}
        course_id = str(body.get('courseId') or '').strip()
        if not course_id:
            return error('courseId is required', 400)

        brief = body.get('brief') or {}
        sources = body.get('sources') or []
        description = body.get('description') or ''
        lessons = body.get('lessons') or []
        mode = body.get('mode') or 'lesson'

        rag.ensure_indexed(course_id, sources, description, lessons)

        title = str(brief.get('title') or '')
        subject = str(brief.get('subject') or '')
        level = str(brief.get('level') or '')
        topics = ', '.join(brief.get('topics') or [])

        if mode == 'describe':
            chunks = rag.retrieve(course_id, f'{title} {subject} overview')
            context = rag.context(chunks, 5000)
            user = '\n\n'.join(
                part
                for part in [
                    f'Title: {title}\nSubject: {subject}\nLevel: {level}\nTopics: {topics}',
                    f'Course material excerpts:\n{context}' if context else '',
                    'Write a course description and 4-6 measurable learning outcomes.',
                    'Respond with JSON only, shaped exactly like:',
                    '{ "description": "3-5 sentence paragraph", "outcomes": ["outcome", "outcome"] }',
                ]
                if part
            )
            parsed = llm.chat_json(SYSTEM_AUTHOR, user, temperature=0.3)
            outcomes = parsed.get('outcomes') if isinstance(parsed, dict) else []
            return jsonify(
                {
                    'description': str(parsed.get('description', '')).strip(),
                    'outcomes': [str(o).strip() for o in (outcomes or []) if str(o).strip()][:6],
                }
            )

        if mode == 'quiz':
            quiz_query = str(body.get('query') or f'{title} {brief.get("lessonTitle", "")}')
            chunks = rag.retrieve(course_id, quiz_query)
            context = rag.context(chunks, 5000)
            requested = [
                q for q in (body.get('types') or ['mcq', 'truefalse', 'fillblank', 'match'])
                if q in ('mcq', 'truefalse', 'fillblank', 'match')
            ] or ['mcq']
            count = min(max(int(body.get('count', 5) or 5), 3), 10)
            user = '\n\n'.join(
                part
                for part in [
                    f'Title: {title}\nSubject: {subject}\nLevel: {level}',
                    f"Section: {brief.get('sectionTitle', '')}" if brief.get('sectionTitle') else '',
                    f"Lesson: {brief.get('lessonTitle', '')}",
                    f'Retrieved course material:\n{context}' if context else '',
                    f'Write {count} assessment questions using only these types: {", ".join(requested)}.',
                    'Respond with JSON only, shaped exactly like:',
                    '{ "questions": [ ... ] } where each question is exactly one of:',
                    '{"type":"mcq","prompt":"...","options":["...","...","...","..."],"answerIndex":0}',
                    '{"type":"truefalse","prompt":"...","options":["True","False"],"answerIndex":0}',
                    '{"type":"fillblank","prompt":"sentence with ___ for the blank","answer":"missing words"}',
                    '{"type":"match","prompt":"...","pairs":[{"left":"...","right":"..."}]}',
                ]
                if part
            )
            parsed = llm.chat_json(SYSTEM_AUTHOR, user, temperature=0.3, max_tokens=2000)
            raw_questions = parsed.get('questions') if isinstance(parsed, dict) else []
            questions = []
            for question in raw_questions or []:
                qtype = str(question.get('type', '')).strip().lower()
                if qtype not in requested:
                    continue
                prompt = str(question.get('prompt', '')).strip()[:1000]
                if not prompt:
                    continue
                item = {'type': qtype, 'prompt': prompt}
                if qtype == 'mcq':
                    options = [
                        str(option).strip()[:300]
                        for option in (question.get('options') or [])
                        if str(option).strip()
                    ][:8]
                    if len(options) < 2:
                        continue
                    try:
                        answer_index = int(question.get('answerIndex', 0) or 0)
                    except (TypeError, ValueError):
                        answer_index = 0
                    item['options'] = options
                    item['answerIndex'] = min(max(answer_index, 0), len(options) - 1)
                elif qtype == 'truefalse':
                    try:
                        answer_index = int(question.get('answerIndex', 0) or 0)
                    except (TypeError, ValueError):
                        answer_index = 0
                    item['options'] = ['True', 'False']
                    item['answerIndex'] = 1 if answer_index == 1 else 0
                elif qtype == 'fillblank':
                    answer = str(question.get('answer', '')).strip()[:300]
                    if not answer:
                        continue
                    item['answer'] = answer
                else:  # match
                    pairs = [
                        {
                            'left': str(pair.get('left', '')).strip()[:200],
                            'right': str(pair.get('right', '')).strip()[:200],
                        }
                        for pair in (question.get('pairs') or [])
                        if pair.get('left') and pair.get('right')
                    ][:10]
                    if len(pairs) < 2:
                        continue
                    item['pairs'] = pairs
                questions.append(item)

            if not questions:
                return error('The AI could not build quiz questions — try again', 502)
            return jsonify({'questions': questions[:count]})

        query = str(body.get('query') or f'{title} {brief.get("sectionTitle", "")} {brief.get("lessonTitle", "")}')
        chunks = rag.retrieve(course_id, query)
        context = rag.context(chunks)
        lesson_type = body.get('lessonType') or 'reading'
        instruction = str(body.get('instruction') or '')

        user = '\n\n'.join(
            part
            for part in [
                f'Title: {title}\nSubject: {subject}\nLevel: {level}',
                f"Section: {brief.get('sectionTitle', '')}" if brief.get('sectionTitle') else '',
                f"Lesson: {brief.get('lessonTitle', '')} (type: {lesson_type})" if brief.get('lessonTitle') else '',
                f'Retrieved course material:\n{context}' if context else '',
                f'Extra instruction: {instruction}' if instruction else '',
                'Write the assessment: the task, what will be graded and how a student should prepare. Plain text, 150-250 words.'
                if lesson_type in ('quiz', 'assignment')
                else 'Write the lesson content: a short intro, the key points with concrete examples, and a takeaway. Plain text with short paragraphs, 200-350 words.',
            ]
            if part
        )
        content = llm.chat(SYSTEM_AUTHOR, user)
        return jsonify({'content': content})
    except GuardError as exc:
        return error(str(exc), exc.status)
    except LLMError as exc:
        return error(str(exc), exc.status)


@app.post('/graph')
def knowledge_graph():
    try:
        body = request.get_json(force=True) or {}
        course_id = str(body.get('courseId') or '').strip()
        if not course_id:
            return error('courseId is required', 400)

        brief = body.get('brief') or {}
        rag.ensure_indexed(
            course_id,
            body.get('sources') or [],
            body.get('description') or '',
            body.get('lessons') or [],
        )
        chunks = rag.sample(course_id, 40)
        if not chunks:
            return error('Add knowledge sources to the course first', 400)
        context = RAG.context(chunks, 7000)
        graph = extract_graph(llm, brief, context)
        return jsonify({'knowledgeGraph': graph})
    except GuardError as exc:
        return error(str(exc), exc.status)
    except LLMError as exc:
        return error(str(exc), exc.status)


@app.post('/extract')
def extract_upload():
    """Read a PDF/image/DOCX/text upload and return its extracted text."""
    file = request.files.get('file')
    if not file or not file.filename:
        return error('Attach a file in the "file" field', 400)

    data = file.read()
    if not data:
        return error('The uploaded file is empty', 400)

    limit_mb = int(os.environ.get('AI_MAX_UPLOAD_MB', '20'))
    if len(data) > limit_mb * 1024 * 1024:
        return error(f'File is larger than {limit_mb}MB', 413)

    try:
        return jsonify(extract(file.filename, data))
    except ExtractError as exc:
        return error(str(exc), exc.status)
    except Exception as exc:  # noqa: BLE001
        message = str(exc)
        if 'tesseract' in message.lower():
            return error('OCR engine (Tesseract) is not available on this machine', 503)
        print('[extract] failed:', message, flush=True)
        return error('Could not read that file', 400)


# --- Knowledge base pipeline -------------------------------------------------
# Unlike /index and /graph (which are bound to one course), these routes take an
# explicit collection name so one institution corpus, the platform corpus and the
# shared pool all use the same machinery.


@app.post('/kb/index')
def kb_index():
    try:
        body = request.get_json(force=True) or {}
        collection = str(body.get('collection') or '').strip()
        if not collection:
            return error('collection is required', 400)

        documents = body.get('documents') or []
        indexed = kb.upsert(collection, documents)
        return jsonify({'indexed': indexed, 'vectors': kb.count(collection)})
    except GuardError as exc:
        return error(str(exc), exc.status)


@app.post('/kb/query')
def kb_query():
    try:
        body = request.get_json(force=True) or {}
        collection = str(body.get('collection') or '').strip()
        if not collection:
            return error('collection is required', 400)

        query_text = str(body.get('query') or '').strip()
        if not query_text:
            return error('query is required', 400)

        k = body.get('k', 8)
        return jsonify({'results': kb.query(collection, query_text, k)})
    except GuardError as exc:
        return error(str(exc), exc.status)


@app.post('/kb/delete')
def kb_delete():
    try:
        body = request.get_json(force=True) or {}
        collection = str(body.get('collection') or '').strip()
        if not collection:
            return error('collection is required', 400)

        ids = body.get('ids')
        removed = kb.delete(collection, ids)
        return jsonify({'deleted': removed, 'vectors': kb.count(collection)})
    except GuardError as exc:
        return error(str(exc), exc.status)


@app.post('/kb/graph')
def kb_graph():
    try:
        body = request.get_json(force=True) or {}
        chunks = body.get('chunks') or []
        if not chunks:
            return error('chunks are required', 400)

        brief = body.get('brief') or {}
        graph = extract_graph_sourced(llm, brief, chunks)
        return jsonify({'knowledgeGraph': graph})
    except GuardError as exc:
        return error(str(exc), exc.status)
    except LLMError as exc:
        return error(str(exc), exc.status)


@app.post('/kb/adjudicate')
def kb_adjudicate():
    try:
        body = request.get_json(force=True) or {}
        pairs = body.get('pairs') or []
        if not pairs:
            return jsonify({'scores': []})
        return jsonify(score_pairs(llm, pairs))
    except GuardError as exc:
        return error(str(exc), exc.status)
    except LLMError as exc:
        return error(str(exc), exc.status)


# --- Voice assistant ---------------------------------------------------------
# Whisper listens, Groq answers, Piper speaks. The browser only records; every
# model call happens here so the client never needs an API key.

ASSISTANT_SYSTEM = (
    'You are Fablet, a teaching assistant inside an instructor console. '
    'Answer in plain conversational speech: two to four short sentences, no markdown, '
    'no lists, no headings, no code blocks. If the question is about the course '
    'material you are given, ground the answer in it. If you do not know, say so '
    'briefly rather than guessing.'
)


@app.get('/speech/status')
def speech_status():
    return jsonify(speech.status())


def _opening_clause(text, max_words=14):
    """The shortest leading phrase worth speaking first.

    Splits on the first clause boundary so audio can start ~0.4s after the model
    replies instead of waiting for a full sentence to be rendered. Falls back to
    the first sentence, then to the whole text.
    """
    body = str(text or '').strip()
    if not body:
        return ''

    # Prefer a natural break inside the first sentence.
    sentence_end = len(body)
    for index, char in enumerate(body):
        if char in '.!?':
            sentence_end = index + 1
            break

    lead = body[:sentence_end]
    for separator in (', ', ' — ', '; ', ': ', ' which ', ' that '):
        cut = lead.find(separator)
        if 8 <= cut <= 90:
            clause = lead[:cut].rstrip(' ,;:—-')
            if len(clause.split()) >= 4:
                return clause.rstrip('.') + '.'

    if len(lead.split()) <= max_words:
        return lead

    # Very long first sentence: take the first few words and do not pretend it
    # is a complete sentence, so the voice does not clip mid-clause.
    return ' '.join(lead.split()[:max_words]).rstrip(',;:—-') + ','


@app.post('/speech/transcribe')
def speech_transcribe():
    """Accept one recorded clip and return its transcript.

    A transcript is validated here, before it can reach the chat model: Whisper
    invents fluent text for noise, and sending that on as a question produces a
    confident answer to something nobody asked.
    """
    file = request.files.get('audio') or request.files.get('file')
    if not file or not file.filename:
        return error('Attach a recording in the "audio" field', 400)

    data = file.read()
    try:
        result = speech.transcribe(
            data,
            filename=file.filename,
            mimetype=file.mimetype,
            language=request.form.get('language') or None,
        )

        if not result['text']:
            return error('I did not catch that — try again', 422)

        verdict = speech.validate_transcript(
            result.get('raw') or {},
            result['text'],
            result.get('language'),
        )
        if not verdict['ok']:
            return error(verdict['reason'] or 'I did not catch that — try again', 422)

        # Never hand the raw provider body onward; the caller only needs the text.
        result.pop('raw', None)
        return jsonify(result)
    except speech.SpeechError as exc:
        return error(str(exc), exc.status)
    except Exception as exc:  # noqa: BLE001
        print('[speech] transcribe failed:', str(exc), flush=True)
        return error('Could not transcribe that recording', 502)


@app.post('/speech/synthesize')
def speech_synthesize():
    """Render assistant text to speech with the local Piper voice."""
    body = request.get_json(force=True) or {}
    text = str(body.get('text') or '').strip()
    try:
        audio = speech.synthesize(text, voice=body.get('voice'))
    except speech.SpeechError as exc:
        return error(str(exc), exc.status)
    except Exception as exc:  # noqa: BLE001
        print('[speech] synthesize failed:', str(exc), flush=True)
        return error('Could not synthesize speech', 502)

    response = app.response_class(audio, mimetype='audio/wav')
    response.headers['Content-Length'] = str(len(audio))
    response.headers['Cache-Control'] = 'no-store'
    return response


@app.post('/assistant/chat')
def assistant_chat():
    """One conversational turn: history in, spoken-friendly reply out.

    `courseId` (optional) grounds the answer in that course's material via the
    same RAG store the lesson generator uses, so the assistant cannot contradict
    the course it is helping with.
    """
    try:
        body = request.get_json(force=True) or {}
        message = str(body.get('message') or '').strip()
        if not message:
            return error('Ask something first', 400)

        history = body.get('history') or []
        course_id = str(body.get('courseId') or '').strip()

        context = ''
        if course_id:
            try:
                chunks = rag.retrieve(course_id, message)
                context = rag.context(chunks, 4000)
            except Exception as exc:  # noqa: BLE001
                print('[assistant] retrieval failed:', str(exc), flush=True)

        # Keep the window tight: spoken turns are short and the guard is shared.
        turns = []
        for entry in history[-8:]:
            role = 'assistant' if entry.get('role') == 'assistant' else 'user'
            content = str(entry.get('content') or '').strip()[:1500]
            if content:
                turns.append(f'{role.title()}: {content}')

        user = '\n\n'.join(
            part
            for part in [
                f'Course material:\n{context}' if context else '',
                '\n'.join(turns) if turns else '',
                f'Instructor asks: {message}',
                'Answer out loud in two to four sentences.',
            ]
            if part
        )

        # A conversation cannot pay the batch pacing interval, so skip the wait
        # (the daily budgets still apply). A person supplies natural spacing.
        reply = llm.chat(ASSISTANT_SYSTEM, user, temperature=0.6, max_tokens=220, pace=False)
        text = reply.strip()

        # Audio starts on a short opening clause rather than the whole first
        # sentence: the rest queues behind it, so time-to-first-word stays under
        # two seconds even when the model writes a long sentence.
        opening = _opening_clause(text)

        return jsonify(
            {
                'reply': text,
                'spoken': opening or text,
                'grounded': bool(context),
                'courseId': course_id or None,
            }
        )
    except GuardError as exc:
        return error(str(exc), exc.status)
    except LLMError as exc:
        return error(str(exc), exc.status)


if __name__ == '__main__':
    port = int(os.environ.get('AI_PORT', '8001'))
    print(f'[ai] Fablet AI service on http://127.0.0.1:{port} (model: {llm.primary_model})', flush=True)
    app.run(host='127.0.0.1', port=port, threaded=True)
