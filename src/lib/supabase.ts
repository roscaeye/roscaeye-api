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
