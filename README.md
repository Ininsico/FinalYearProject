# Fablet

Fablet is an online teaching academy. Courses across mathematics, physics,
computer science, business and design are drafted with AI, directed by
instructors, and delivered to students as short video, reading, exercise and
quiz lessons. Institutions run their own academies on the platform with seat
plans, member management, and the same AI course-building tools.

## Repository layout

| Path | What lives there |
| --- | --- |
| `apps/web` | Marketing site and the student, institution and admin consoles (React 19, Vite, Tailwind v4) |
| `apps/api` | The API service: auth, courses, subscriptions, payments (Node 24, Express 5, MongoDB) |
| `apps/mobile` | Flutter companion app — scaffolding, not a shipped surface |
| `apps/desktop` | Tauri desktop shell — scaffolding, not a shipped surface |
| `services/ai` | Course content generation: RAG, lessons, quizzes, knowledge graphs (Flask, ChromaDB, Groq) |
| `deploy` | Deployment tooling, VM pipeline references and configs |
| `docs` | [Documentation index](docs/README.md) — architecture, API contract, runbooks |

## Documentation

Start at [docs/README.md](docs/README.md). The three worth reading first:

- **[docs/architecture.md](docs/architecture.md)** — how the processes fit
  together and why the split exists.
- **[docs/api/openapi.yaml](docs/api/openapi.yaml)** — the full HTTP contract,
  every route and status code.
- **[docs/deployment.md](docs/deployment.md)** — the push-to-production pipeline.

Each package also has its own README: [apps/api](apps/api/README.md),
[apps/web](apps/web/README.md), [services/ai](services/ai/README.md),
[deploy](deploy/README.md).

## Local development

```sh
# web — dev server proxies /api to 127.0.0.1:4000
cd apps/web && npm install && npm run dev

# api — needs a MongoDB reachable via apps/api/.env
cd apps/api && npm install && PORT=4000 npm run dev

# ai service — needs GROQ_API_KEY in services/ai/.env
cd services/ai && powershell -File setup.ps1     # Windows first-time setup
.\.venv\Scripts\python.exe app.py
```

The port matters: the web dev server proxies `/api` to **4000**, while
`apps/api/src/config/env.js` defaults `PORT` to **3000**. Either set `PORT=4000`
or change the proxy in `apps/web/vite.config.js`.

The API refuses to start without `MONGODB_URI`, `JWT_ACCESS_SECRET` and
`JWT_REFRESH_SECRET`. Everything else — Stripe, Binance, Cloudinary, the mail
gateway, the AI service — reports a readiness flag rather than failing, so the API
boots and degrades honestly without them. See
[apps/api/.env.example](apps/api/.env.example).

## Deployment

Pushing to `main` ships automatically: GitHub sends a push webhook to the deploy
receiver on the VM, which pulls, builds, and publishes — assets first, then an
atomic `index.html` flip. The full runbook is in
[docs/deployment.md](docs/deployment.md).

## What is not built

Stated plainly so nobody hunts for it:

- The premium **orchestration engine** validates and queues a brief; it does not
  run a swarm. The entitlement gate is real.
- The **AI video agent** is gated and returns `coming_soon`.
- `apps/mobile` and `apps/desktop` are templates.
- There is no CLI. [`docs/architecture/vision.md`](docs/architecture/vision.md)
  is a historical vision document and describes software that does not exist.

## License

No license file is included yet. Until one is added, all rights are reserved.
