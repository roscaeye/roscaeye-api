import Anthropic from "@anthropic-ai/sdk";
import { env } from "../env";

/**
 * The Eye — Rosca's verdict pipeline.
 *
 * normalize take  →  argue FOR  ┐
 *                                ├→  judge → { verdict, score, note }
 *                    argue AGAINST ┘
 *
 * Model: claude-haiku-4-5-20251001 (fast + cheap; ideal for a 4-call pipeline).
 * Haiku 4.5 supports structured outputs (used for the judge) but NOT the `effort`
 * parameter or adaptive-thinking budgets — so we don't set them.
 */

const MODEL = "claude-haiku-4-5-20251001";

const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

/* ----------------------------- usage accounting ---------------------------- */

export interface PipelineUsage {
  input: number;
  output: number;
  cacheRead: number;
}
const zeroUsage = (): PipelineUsage => ({ input: 0, output: 0, cacheRead: 0 });

function addUsage(
  acc: PipelineUsage,
  u:
    | {
        input_tokens?: number | null;
        output_tokens?: number | null;
        cache_read_input_tokens?: number | null;
      }
    | undefined,
): PipelineUsage {
  if (!u) return acc;
  acc.input += u.input_tokens ?? 0;
  acc.output += u.output_tokens ?? 0;
  acc.cacheRead += u.cache_read_input_tokens ?? 0;
  return acc;
}

function textOf(msg: Anthropic.Message): string {
  return msg.content
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("")
    .trim();
}

/* --------------------------------- prompts --------------------------------- */
// System prompts are STABLE across every request → ideal prompt-cache prefixes.
// We mark each with cache_control. NOTE: Haiku 4.5's minimum cacheable prefix is
// ~4096 tokens, and these prompts are far shorter, so caching is effectively a
// no-op today (usage.cache_read stays 0). It costs nothing to leave the markers
// in place, and they start paying off the moment a prompt grows past the floor
// (e.g. if you enrich the judge rubric with few-shot examples). See README.

const NORMALIZE_SYSTEM = `You are the intake clerk at Rosca, a conviction engine.
Rewrite the user's "take" into ONE clear, self-contained declarative claim that captures their stance.
- Keep their position and intensity; do not soften, argue, or fact-check.
- Resolve vague references ("it", "they", "this") into concrete nouns where obvious.
- Strip filler and hedging. If the input is a question, restate it as the implied claim.
- Max 30 words. Output ONLY the claim — no quotes, no preamble, no explanation.`;

const FOR_SYSTEM = `You are the Advocate in Rosca's verdict engine.
Given a claim, give the single strongest, most honest argument FOR it.
- 2 sentences max. Concrete and specific. No hedging, no "on the other hand".
- Output only the argument.`;

const AGAINST_SYSTEM = `You are the Skeptic in Rosca's verdict engine.
Given a claim, give the single strongest, most honest argument AGAINST it.
- 2 sentences max. Concrete and specific. No hedging.
- Output only the argument.`;

const JUDGE_SYSTEM = `You are the Eye — the impartial judge at the center of Rosca, a conviction engine with a warm, groovy-retro bakery personality ("the eye in the loop").
You receive a normalized take plus the strongest case FOR and AGAINST it. Render a verdict.

Conviction score (0-100): how much defensible conviction the take carries — a blend of how likely it is to be right, how bold it is, and how well it survives the counter-argument.
- 0-25   COPE     — weak, hedged, or clearly wrong; the eye is unconvinced.
- 26-50  MAYBE    — a crumb of truth, but it needs to bake longer.
- 51-75  BASED    — solid, defensible conviction; the eye nods.
- 76-100 DIAMOND  — bold AND holds up under fire; pure conviction.

Choose the verdict whose band contains your score — score and verdict MUST agree.

The note: 1-2 sentences in Rosca's voice — warm, wry, a little baker-ish, direct but never cruel. Speak to the take's author. No emojis.

Respond with ONLY a JSON object (no markdown, no preamble):
{"verdict":"COPE|MAYBE|BASED|DIAMOND","score":<integer 0-100>,"note":"<1-2 sentences>"}`;

// JSON Schema for the judge's structured output. Numeric min/max aren't supported
// by structured outputs, so we clamp `score` server-side after parsing.
const JUDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "score", "note"],
  properties: {
    verdict: { type: "string", enum: ["COPE", "MAYBE", "BASED", "DIAMOND"] },
    score: { type: "integer" },
    note: { type: "string" },
  },
} as const;

/* ---------------------------------- steps ---------------------------------- */

async function step(system: string, user: string, maxTokens: number) {
  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: user }],
  });
  return { text: textOf(msg), usage: msg.usage };
}

function clampScore(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return 50;
  return Math.max(1, Math.min(100, n));
}

// The score band is authoritative for the stamp, so the verdict label can never
// contradict the gauge the frontend draws from `score`.
function bandVerdict(score: number): "COPE" | "MAYBE" | "BASED" | "DIAMOND" {
  if (score <= 25) return "COPE";
  if (score <= 50) return "MAYBE";
  if (score <= 75) return "BASED";
  return "DIAMOND";
}

const FALLBACK_NOTE: Record<string, string> = {
  COPE: "The eye is unconvinced. Bring receipts next time.",
  MAYBE: "A crumb of truth in there — let it bake a little longer.",
  BASED: "Solid conviction. The eye nods slowly.",
  DIAMOND: "Pure conviction. Sealed in the loop.",
};

function extractJson(s: string): { verdict?: string; score?: unknown; note?: unknown } {
  // Tolerant of code fences or stray prose around the object.
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a === -1 || b === -1 || b < a) throw new Error("judge returned no JSON object");
  return JSON.parse(s.slice(a, b + 1));
}

/* -------------------------------- pipeline --------------------------------- */

export interface VerdictResult {
  normalized: string;
  forCase: string;
  againstCase: string;
  verdict: "COPE" | "MAYBE" | "BASED" | "DIAMOND";
  score: number;
  note: string;
  model: string;
  usage: PipelineUsage;
}

export async function runPipeline(take: string): Promise<VerdictResult> {
  const usage = zeroUsage();

  // 1. Normalize the raw take into a clean claim.
  const norm = await step(NORMALIZE_SYSTEM, take, 120);
  addUsage(usage, norm.usage);
  const normalized = norm.text || take;

  // 2. Argue for / against — independent, so run them concurrently.
  const [forR, againstR] = await Promise.all([
    step(FOR_SYSTEM, normalized, 200),
    step(AGAINST_SYSTEM, normalized, 200),
  ]);
  addUsage(usage, forR.usage);
  addUsage(usage, againstR.usage);

  // 3. Judge — structured output guarantees the JSON contract.
  const judgeUser = `TAKE: ${normalized}\n\nCASE FOR: ${forR.text}\n\nCASE AGAINST: ${againstR.text}`;
  const judgeMsg = await client.messages.create({
    model: MODEL,
    max_tokens: 400,
    system: [{ type: "text", text: JUDGE_SYSTEM, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: judgeUser }],
    // Structured outputs (Haiku 4.5 supported). Cast keeps this compiling across
    // SDK versions; the JSON instruction in JUDGE_SYSTEM is the belt-and-suspenders
    // fallback if a given SDK build doesn't forward output_config.
    output_config: { format: { type: "json_schema", schema: JUDGE_SCHEMA } },
  } as Anthropic.MessageCreateParamsNonStreaming);
  addUsage(usage, judgeMsg.usage);

  const parsed = extractJson(textOf(judgeMsg));
  const score = clampScore(parsed.score);
  const verdict = bandVerdict(score);
  const note = String(parsed.note ?? "").trim() || FALLBACK_NOTE[verdict];

  return {
    normalized,
    forCase: forR.text,
    againstCase: againstR.text,
    verdict,
    score,
    note,
    model: MODEL,
    usage,
  };
}
