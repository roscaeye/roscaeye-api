import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { env, supabaseEnabled } from "../env";
import type { PipelineUsage } from "./anthropic";

const supabase = supabaseEnabled
  ? createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    })
  : null;

/** Hash the IP before storage so we never persist raw addresses. */
export function hashIp(ip: string): string {
  return crypto
    .createHash("sha256")
    .update(env.IP_HASH_SALT + "|" + ip)
    .digest("hex")
    .slice(0, 32);
}

export interface VerdictLog {
  take: string;
  normalized: string;
  verdict: string;
  score: number;
  note: string;
  forCase: string;
  againstCase: string;
  model: string;
  usage: PipelineUsage;
  ipHash: string;
  latencyMs: number;
}

/**
 * Fire-and-forget verdict log. No-ops when Supabase isn't configured.
 * Throws on insert error so the caller can `.catch()` and warn — it never
 * blocks or fails the user's request.
 */
export async function logVerdict(row: VerdictLog): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.from("verdicts").insert({
    take: row.take,
    normalized: row.normalized,
    verdict: row.verdict,
    score: row.score,
    note: row.note,
    for_case: row.forCase,
    against_case: row.againstCase,
    model: row.model,
    input_tokens: row.usage.input,
    output_tokens: row.usage.output,
    cache_read_tokens: row.usage.cacheRead,
    latency_ms: row.latencyMs,
    ip_hash: row.ipHash,
  });
  if (error) throw error;
}

/* ----------------------------- read endpoints ------------------------------ */
// These power the public dashboard. They never select ip_hash — only the take,
// verdict, score, and timestamp are ever exposed.

export interface RecentVerdict {
  take: string;
  verdict: string;
  score: number;
  createdAt: string;
}

export async function getRecent(limit = 20): Promise<RecentVerdict[]> {
  if (!supabase) return [];
  const n = Math.min(Math.max(limit, 1), 50);
  const { data, error } = await supabase
    .from("verdicts")
    .select("take, verdict, score, created_at")
    .order("created_at", { ascending: false })
    .limit(n);
  if (error) throw error;
  return (data ?? []).map((r) => ({
    take: r.take,
    verdict: r.verdict,
    score: r.score,
    createdAt: r.created_at,
  }));
}

export interface Stats {
  total: number;
  avgScore: number;
  breakdown: { COPE: number; MAYBE: number; BASED: number; DIAMOND: number };
  mostBased: { take: string; verdict: string; score: number } | null;
  supabase: boolean;
  updatedAt: string;
}

export async function getStats(): Promise<Stats> {
  const now = new Date().toISOString();
  const empty: Stats = {
    total: 0,
    avgScore: 0,
    breakdown: { COPE: 0, MAYBE: 0, BASED: 0, DIAMOND: 0 },
    mostBased: null,
    supabase: false,
    updatedAt: now,
  };
  if (!supabase) return empty;

  // Exact total via a head count.
  const { count } = await supabase
    .from("verdicts")
    .select("*", { count: "exact", head: true });

  // Distribution + average from the most recent rows (bounded).
  const { data, error } = await supabase
    .from("verdicts")
    .select("verdict, score")
    .order("created_at", { ascending: false })
    .limit(5000);
  if (error) throw error;

  const breakdown: Record<string, number> = { COPE: 0, MAYBE: 0, BASED: 0, DIAMOND: 0 };
  let sum = 0;
  for (const r of data ?? []) {
    if (r.verdict in breakdown) breakdown[r.verdict]++;
    sum += r.score ?? 0;
  }
  const sampleN = (data ?? []).length;
  const avgScore = sampleN ? Math.round(sum / sampleN) : 0;

  // Highest-scoring take of all time.
  const { data: top } = await supabase
    .from("verdicts")
    .select("take, verdict, score")
    .order("score", { ascending: false })
    .limit(1);
  const mostBased =
    top && top[0]
      ? { take: top[0].take, verdict: top[0].verdict, score: top[0].score }
      : null;

  return {
    total: count ?? sampleN,
    avgScore,
    breakdown: breakdown as Stats["breakdown"],
    mostBased,
    supabase: true,
    updatedAt: now,
  };
}
