# Documentation

Everything an engineer needs to run, extend or operate Fablet. The root
[README](../README.md) is the one-screen overview; this folder is the detail.

| Document | What it answers |
| --- | --- |
| [api/openapi.yaml](api/openapi.yaml) | The HTTP contract of `apps/api` — every route, payload, status code and schema (OpenAPI 3.1). |
| [architecture.md](architecture.md) | How the surfaces fit together: web → API → AI service → MongoDB/Chroma, and why the split exists. |
| [deployment.md](deployment.md) | The push-to-production pipeline, VM layout, email stack, and manual operations. |
| [knowledge-graph.md](knowledge-graph.md) | Ingestion pipeline, scopes, provenance, and the concept-merge review queue. |
| [stripe-implementation.md](stripe-implementation.md) | How billing actually works in code: accounts, plans, checkout, webhooks, crypto. |
| [stripe-deployment.md](stripe-deployment.md) | The billing runbook: dashboard setup, env vars, verification, troubleshooting. |
| [design.md](design.md) | The design system: colour, type, spacing, surfaces, motion, and copy voice. |
| [architecture/vision.md](architecture/vision.md) | Historical product vision, kept for research context only. |

## Reading order for a new engineer

1. Root [README](../README.md) for what the product is.
2. [architecture.md](architecture.md) for the system shape.
3. [api/openapi.yaml](api/openapi.yaml) next to `apps/api/src/routes` for the contract.
4. [knowledge-graph.md](knowledge-graph.md) before touching anything AI-related.
5. [deployment.md](deployment.md) before merging to `main` — a merge ships.

## Documentation conventions

- API routes are annotated in code with a file-level JSDoc block naming the
  mount point, guards, and every route the file exports.
- OpenAPI path files under `docs/api/paths/` are the source of truth for
  request/response shapes; each operation carries an `operationId` matching the
  handler function.
- Python modules open with a docstring describing the module contract and the
  environment variables it reads.
- When behaviour and docs disagree, the code is right — fix the doc in the same
  commit.
