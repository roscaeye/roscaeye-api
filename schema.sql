-- ============================================================
--  Rosca — verdict log
--  Run this in Supabase: Dashboard → SQL Editor → paste → Run
-- ============================================================

create table if not exists public.verdicts (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),

  -- what the user submitted + the pipeline's working text
  take              text not null,
  normalized        text,
  for_case          text,
  against_case      text,

  -- the verdict
  verdict           text not null,        -- COPE | MAYBE | BASED | DIAMOND
  score             int  not null,        -- 0-100
  note              text,

  -- telemetry
  model             text,
  input_tokens      int,
  output_tokens     int,
  cache_read_tokens int,
  latency_ms        int,

  -- privacy: a salted SHA-256 hash of the IP, never the raw address
  ip_hash           text
);

create index if not exists verdicts_created_at_idx on public.verdicts (created_at desc);
create index if not exists verdicts_verdict_idx    on public.verdicts (verdict);

-- Lock the table down. The backend uses the SERVICE ROLE key, which bypasses
-- RLS, so it can still insert/read. With RLS enabled and NO policies, the public
-- anon/auth keys get zero access — exactly what we want for a write-only log.
alter table public.verdicts enable row level security;
