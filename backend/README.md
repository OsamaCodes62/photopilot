# PhotoPilot backend

FastAPI service that holds the Gemini key, debits a credit, calls the model, stores the result and
hands the app a signed URL. See `plan/06-milestone-2-backend.md` and
`plan/decisions/ADR-003-cross-cutting-conventions.md` (normative).

```bash
uv sync
PHOTOPILOT_ENV_FILE=.env.development uv run uvicorn app.main:app --reload
```

Local profiles are intentionally separate:

- `.env.development` uses the PostgreSQL 17 container in `../compose.dev.yml`,
  the local object store and unenforced device attestation. It is also copied
  to the default `.env`, so ordinary local commands remain safe.
- `.env.production` uses the provisioned Supabase database and production
  validation. It is for production-shaped local checks only; Railway receives
  the same settings through service variables rather than this file.
- `.env.testing` mirrors the Railway `testing` service (testing Supabase
  project, `photopilot_testing` Mongo database) for testing-shaped local checks.

Each hosted profile's `PHOTOPILOT_ADMIN_API_TOKEN` matches the ops dashboard's
`OPS_TEST_BACKEND_ADMIN_TOKEN` / `OPS_PROD_BACKEND_ADMIN_TOKEN`; the local
`.env` / `.env.development` token is local-only.

Select a profile for every process that needs settings, including Alembic:

```bash
docker compose -f ../compose.dev.yml up -d db
PHOTOPILOT_ENV_FILE=.env.development uv run alembic upgrade head
PHOTOPILOT_ENV_FILE=.env.production uv run alembic current
```

All four files are git-ignored. `.env.example` remains the committed list of
supported names and contains no credentials.
