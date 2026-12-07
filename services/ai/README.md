# Fablet AI service

Flask + ChromaDB microservice behind course generation, the knowledge graph and
the voice assistant.

```
apps/web  console
        │  (via the Node backend — the only caller)
        ▼
apps/api  /api/admin/courses/:id/ai/*  ·  /api/institutions/modules/:id/ai/*
          /api/{admin,institutions}/knowledge/*  ·  /api/institutions/assistant/*
        │  X-AI-Key shared secret
        ▼
AI service (this folder, 127.0.0.1:8001)
   Flask  →  Guard (pacing + daily budgets)  →  Groq (gpt-oss · whisper)
        │                                     →  Piper (local TTS, ONNX)
        ▼
   ChromaDB (persistent) + data/piper (voice models)
```

## Layout

```
services/ai/
├── app.py            Flask app: every route lives here
├── guard.py          pacing, daily request/token budgets
├── llm.py            Groq chat client: retries, fallback model, truncation
├── rag.py            per-course RAG for lesson generation
├── graph.py          concept graph for the course editor (legacy)
├── graph_source.py   concept graph with per-node citations (knowledge base)
├── merge.py          batched concept-merge adjudication
├── kb.py             Chroma store with explicit collection names
├── extract.py        PDF / DOCX / image OCR / text → text + page map
├── speech.py         Whisper transcription + Piper synthesis, with a
│                     hallucination gate in front of the model
├── voices/
│   └── download.py   one-off Piper voice downloader
├── tests/
│   ├── test_voice.py       Piper → Whisper round trip
│   ├── test_assistant.py   multi-turn conversation quality
│   └── test_routes.py      route registration and synthesis through Flask
├── data/             gitignored: chroma/ and piper/ models
└── setup.ps1         Windows first-time setup
```

## What it does

- **RAG (vector)**: course knowledge sources, description and lesson content are
  chunked and embedded into a per-course Chroma collection (cosine similarity).
  Every generation request retrieves the most relevant chunks and grounds the
  prompt in them — no lexical guessing.
- **Generation**: course description + learning outcomes, per-lesson content,
  and quiz/assignment briefs, all via Groq (`openai/gpt-oss-120b`, falling back
  to `openai/gpt-oss-20b`).
- **Knowledge graph**: extracts concept nodes with typed edges and, in the
  knowledge-base pipeline, the exact chunk each node came from so the console can
  cite a page. The backend persists the graph.
- **Voice**: Whisper transcribes a recording, Groq answers, and Piper speaks the
  reply locally. A transcript is validated before it can reach the chat model, so
  a hallucination never becomes a question.
- **Guardrails**: paced calls with a requests/min cap, daily request and token
  budgets, prompt truncation, token caps, retries with backoff on Groq 429s.
  Live conversation passes `pace=False` so it does not pay the batch interval;
  the daily budgets still apply. Limits live in `.env`.

## Run

```sh
cd services/ai
.venv\Scripts\python.exe app.py        # Windows
# or:  .venv/bin/python app.py         # macOS/Linux
```

First install on Windows: `powershell -File setup.ps1` (creates the venv, installs
deps and pre-fetches the embedding model).

> The Chroma embedding bundle (~80MB) lives on a slow S3 bucket; the library's
> built-in downloader has a short read timeout and will fail on slow links.
> `setup.ps1` pre-downloads it once into `~/.cache/chroma/onnx_models` with a
> long timeout and verifies the SHA256, after which everything runs offline.

First run downloads the local embedding model (one-off) and creates `data/chroma`.

### Voice model

Piper needs one voice on disk. Download it once (the deploy script does this
automatically when `piper-tts` is installed):

```sh
.venv/bin/python voices/download.py                  # en_US-amy-medium
.venv/bin/python voices/download.py en_GB-alba-medium
```

Models land in `data/piper/` (gitignored). If a voice is missing the assistant
falls back to the browser's own speech synthesis — it never goes silent.

## Tests

Run from this directory; each script is standalone.

```sh
python tests/test_voice.py       # needs GROQ_API_KEY and a local Piper voice
python tests/test_assistant.py   # conversation quality and spoken length
python tests/test_routes.py      # route registration + synthesis via Flask
```

## Environment

Everything is optional except `GROQ_API_KEY`, and each variable has a working
default so the service starts on a bare checkout.

| Variable | Default | Effect |
| --- | --- | --- |
| `GROQ_API_KEY` | — | **Required for anything that talks to a model.** Absent: `/generate`, `/graph`, `/kb/*`, `/speech/transcribe` and `/assistant/chat` answer 503 |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | Primary chat model, surfaced by `/health` |
| `GROQ_FALLBACK_MODEL` | `openai/gpt-oss-20b` | Tried when the primary answers 404 (a retired model name) |
| `GROQ_API_URL` | Groq's OpenAI-compatible URL | Override for a proxy or a compatible provider |
| `AI_SERVICE_KEY` | empty | Non-empty: every route except `/health` and `/status` requires `X-AI-Key` |
| `AI_PORT` | `8001` | Bind port. The host is always `127.0.0.1` |
| `AI_MAX_REQUESTS_PER_MIN` | `20` | Pacing: one call per 3s |
| `AI_DAILY_REQUEST_BUDGET` | `500` | 429 past this, resets at UTC midnight |
| `AI_DAILY_TOKEN_BUDGET` | `600000` | 429 past this |
| `AI_MAX_TOKENS_PER_CALL` | `1200` | Hard ceiling; a caller cannot raise it |
| `AI_MAX_PROMPT_CHARS` | `12000` | The user prompt is truncated from the end |
| `AI_MAX_EXTRACT_CHARS` | `200000` | Extracted text is sliced to this |
| `AI_MAX_UPLOAD_MB` | `20` | `/extract` answers 413 above this (Flask hard cap is 21 MB) |
| `TESSERACT_CMD` | auto-detected | OCR binary. Without it, image extraction answers 503 |
| `WHISPER_MODEL` | `whisper-large-v3-turbo` | Primary speech-to-text model |
| `WHISPER_FALLBACK_MODEL` | `whisper-large-v3` | Secondary |
| `PIPER_VOICE` | `en_US-amy-medium` | Default TTS voice |
| `PIPER_VOICES_DIR` | `data/piper` | Where voice models live |

Two limits are enforced, not one: this service paces and budgets the **process**,
while the Node API enforces a per-account daily budget in Mongo. Both are needed —
one is a cost limit, the other is a product limit.

## Transcript validation

Whisper answers silence, breathing and keyboard noise with confident, fluent text.
Left alone, that text becomes a question nobody asked and the model answers it
just as confidently. So `speech.validate_transcript` runs before any transcript
can reach the chat model, and checks in this order:

1. **Segment confidence** — mean `no_speech_prob` > 0.55, mean `avg_logprob` < -1.0,
   or max `compression_ratio` > 2.4 (a looped decode) means noise.
2. **Almost nothing there** — fewer than two alphanumeric characters.
3. **Wrong script** — non-Latin characters, or characters well outside Latin-1.
4. **Wrong language** — a detected language Fablet does not answer in, with more
   than three words.
5. **A known hallucination** — "thank you for watching", "subscribe to", "amara.org"
   and friends, compared normalised so case and punctuation cannot smuggle one through.
6. **One token repeated** three or more times.

A rejection answers `422` with a sentence the user can act on. `speech/synthesize`
is the only route that returns binary (a complete WAV); when Piper or a voice model
is missing it answers `503` with `fallback: "browser"`, and the web client speaks
the text with `speechSynthesis` instead.

## Endpoints (all require `X-AI-Key` when AI_SERVICE_KEY is set)

### Course generation

| Method | Path | Body |
|---|---|---|
| GET  | `/health`  | — |
| GET  | `/status`  | — |
| POST | `/index`   | `{ courseId, sources[], description, lessons[] }` |
| POST | `/generate`| `{ courseId, mode: "describe" \| "lesson" \| "quiz", brief, query, lessonType, instruction, sources[], description, lessons[] }` |
| POST | `/graph`   | `{ courseId, brief, sources[], description, lessons[] }` |
| POST | `/extract` | multipart `file` |

### Knowledge base

| Method | Path | Body |
|---|---|---|
| POST | `/kb/index`      | `{ collection, documents[{id,text,metadata}] }` |
| POST | `/kb/query`      | `{ collection, query, k }` |
| POST | `/kb/delete`     | `{ collection, ids? }` |
| POST | `/kb/graph`      | `{ brief, chunks[{id,text,page}] }` |
| POST | `/kb/adjudicate` | `{ pairs[{a,b}] }` |

### Voice

| Method | Path | Body |
|---|---|---|
| GET  | `/speech/status`     | — |
| POST | `/speech/transcribe` | multipart `audio` → `{ text, language, segments }` |
| POST | `/speech/synthesize` | `{ text, voice? }` → `audio/wav` |
| POST | `/assistant/chat`    | `{ message, courseId?, history? }` → `{ reply, spoken, grounded }` |
