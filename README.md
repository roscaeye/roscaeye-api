# Rosca — Verdict Backend (The Eye)

The real verdict engine behind roscaeye.xyz. A Fastify server with one job: take a
hot take and run it through a multi-step Claude Haiku pipeline that returns a
verdict stamp, a 0–100 conviction score, and a one-liner from the Eye.

```
POST /verdict   { "take": "Solana flips Ethereum before 2027." }
            →   { "verdict": "BASED", "score": 68, "note": "…", "normalized": "…" }
GET  /stats     → { total, avgScore, breakdown{COPE,MAYBE,BASED,DIAMOND}, mostBased, supabase, updatedAt }
GET  /recent    → { verdicts: [{ take, verdict, score, createdAt }], updatedAt }   (?limit=1..50, default 20)
GET  /health    → { ok, supabase, ts }
GET  /          → service info
```

### Dashboard read endpoints (`/stats`, `/recent`)

Power `dashboard.html` and the homepage "Eye Stats" section. Both read the existing
`verdicts` table — **no new SQL, no schema change**. They are **read-only, not
rate-limited**, and lightly cached in-memory (~15s) so the dashboard's 20s
auto-refresh and many viewers don't hammer Supabase. **Privacy:** they select only
`take`, `verdict`, `score`, `created_at` — `ip_hash` is never queried or exposed.
With Supabase unconfigured they return zeroed/empty payloads (HTTP 200), so the
dashboard degrades gracefully.

## The pipeline

Each `/verdict` call makes four `claude-haiku-4-5-20251001` calls:

```
1. normalize   raw take      → one clean, self-contained claim
2. argue FOR   the claim     → strongest honest case for   ┐ (run in parallel)
3. argue AGAINST the claim    → strongest honest case against ┘
4. judge       claim+for+against → { verdict, score, note }   (structured output)
```

The judge uses **structured outputs** (JSON Schema) so the response always matches
the contract the frontend expects. The score is clamped 0–100 server-side, and the
**verdict label is derived from the score band** so the stamp colour can never
disagree with the gauge:

| Score   | Verdict   |
| ------- | --------- |
| 0–25    | `COPE`    |
| 26–50   | `MAYBE`   |
| 51–75   | `BASED`   |
| 76–100  | `DIAMOND` |

## What's in the box

- **Fastify 5**, run with `tsx` — no build step.
- **Rate limiting** — 3 verdicts per IP per day (`@fastify/rate-limit`).
- **CORS** — `roscaeye.xyz`, `www.roscaeye.xyz`, and `localhost`/`127.0.0.1` (any
  port). Add more via `ALLOWED_ORIGINS`.
- **Supabase logging** — every verdict logged (optional; skipped if unconfigured).
  IPs are SHA-256 hashed before storage, never stored raw.
- `trustProxy` on, so per-IP limits use the real client IP behind Railway's proxy.

## Local development

```bash
cd backend
cp .env.example .env        # add your ANTHROPIC_API_KEY
npm install
npm run dev                 # http://localhost:8080  (auto-reloads)
```

Smoke test:

```bash
curl -s localhost:8080/health
curl -s -X POST localhost:8080/verdict \
  -H 'Content-Type: application/json' \
  -d '{"take":"Memecoins are the only honest market."}'
```

`npm run typecheck` runs `tsc --noEmit`.

## Environment variables

| Var                         | Required | Default  | Notes                                            |
| --------------------------- | :------: | -------- | ------------------------------------------------ |
| `ANTHROPIC_API_KEY`         | ✅       | —        | console.anthropic.com → API keys                 |
| `PORT`                      |          | `8080`   | Railway sets this automatically                  |
| `NODE_ENV`                  |          | `development` |                                             |
| `SUPABASE_URL`              |          | —        | enables logging when set with the key below      |
| `SUPABASE_SERVICE_ROLE_KEY` |          | —        | **service role** key — server-side only          |
| `RATE_LIMIT_MAX`            |          | `3`      | verdicts per IP per window                        |
| `RATE_LIMIT_WINDOW`         |          | `1 day`  | duration string (`@fastify/rate-limit`)          |
| `ALLOWED_ORIGINS`           |          | —        | extra CORS origins, comma-separated              |
| `IP_HASH_SALT`              |          | —        | salt for hashing IPs; set a long random string   |

## Supabase setup

1. Create a project at [supabase.com](https://supabase.com).
2. **SQL Editor → New query →** paste [`schema.sql`](./schema.sql) **→ Run.** This
   creates the `verdicts` table and enables RLS (locked down; the service-role key
   bypasses it).
3. **Project Settings → API** → copy the **Project URL** and the **`service_role`**
   key into `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`.

Leave both unset to run without logging — the server just skips it.

## Deploy to Railway

1. Push this repo (or the `backend/` folder as its own repo) to GitHub.
2. [railway.app](https://railway.app) → **New Project → Deploy from GitHub** → pick
   the repo. If `backend/` is a subfolder, set the service **Root Directory** to
   `backend`. Nixpacks auto-detects Node and runs `npm install` → `npm start`
   (`railway.json` is already configured, healthcheck on `/health`).
3. **Variables** tab → add `ANTHROPIC_API_KEY`, the two `SUPABASE_*` vars, and
   `IP_HASH_SALT`. Don't set `PORT` — Railway injects it.
4. Deploy. Grab the public URL (**Settings → Networking → Generate Domain**), e.g.
   `https://rosca-verdict-production.up.railway.app`.
5. Verify: `curl https://your-app.up.railway.app/health`.

## Point the frontend at it

In `../assets/main.js`, set the production URL (search for `VERDICT_API`):

```js
const VERDICT_API = ... : (window.ROSCA_VERDICT_API ||
  "https://your-app.up.railway.app/verdict");   // ← your Railway domain + /verdict
```

Or, without editing the file, drop this into `index.html` before `main.js`:

```html
<script>window.ROSCA_VERDICT_API = "https://your-app.up.railway.app/verdict";</script>
```

On `localhost` the frontend automatically calls `http://localhost:8080/verdict`,
so local dev needs no change.

## Prompt caching — guidance

The system prompt for each step is **stable across every request**, which is the
ideal shape for prompt caching, so each call already marks its system block with
`cache_control: {type: "ephemeral"}` and puts the volatile per-request text in the
user message (the cache-friendly layout: stable prefix first, volatile content
last).

**The honest caveat:** prompt caching only kicks in once the cached prefix crosses
the model's minimum, and for **Haiku 4.5 that minimum is ~4096 tokens**. Our step
prompts are a few hundred tokens each — well under the floor — so today caching is
a **silent no-op** (`usage.cache_read_input_tokens` stays `0`). It costs nothing to
leave the markers in; they start paying off automatically if a prompt grows past
4096 tokens.

**When it will actually help:** the judge's system prompt is the natural candidate
to grow — if you enrich the rubric with few-shot examples (good takes vs. bad,
calibrated scores) and it crosses ~4096 tokens, every concurrent user hitting the
judge then reads that rubric from cache at ~0.1× input cost. To verify it's
working, log `judgeMsg.usage.cache_read_input_tokens` (already aggregated into the
Supabase `cache_read_tokens` column) — non-zero means cache hits.

Other caching notes baked into the design:
- Don't interpolate timestamps / IDs into the system prompts (we don't) — any byte
  change in the prefix invalidates the cache.
- Keep the model fixed (caches are model-scoped).
- The verdict pipeline calls are independent requests; they share the *same*
  per-step system prompt across all users, which is what makes the rubric cacheable
  once it's large enough.

## Notes & limits

- **Rate limiting is in-memory** (per server instance) and resets on redeploy. For
  a single Railway instance that's fine. If you scale to multiple instances or want
  the limit to survive restarts, back it with a shared store (Redis, or a Supabase
  count of today's verdicts per `ip_hash`).
- A failed pipeline call (e.g. Anthropic hiccup) returns **502** and still counts
  against the daily limit, since the limiter runs before the request body is
  processed. In practice the frontend blocks sub-3-char takes client-side, so the
  common path is clean.
- Model is pinned to `claude-haiku-4-5-20251001` in `src/lib/anthropic.ts`.
