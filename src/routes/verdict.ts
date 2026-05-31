import type { FastifyPluginAsync } from "fastify";
import { runPipeline } from "../lib/anthropic";
import { logVerdict, hashIp } from "../lib/supabase";
import { env } from "../env";

const bodySchema = {
  type: "object",
  required: ["take"],
  additionalProperties: false,
  properties: {
    take: { type: "string", minLength: 3, maxLength: 240 },
  },
} as const;

export const verdictRoutes: FastifyPluginAsync = async (app) => {
  app.post<{ Body: { take: string } }>(
    "/verdict",
    {
      schema: { body: bodySchema },
      config: {
        // 3 verdicts per IP per day (per env). Keyed off the real client IP,
        // which Fastify resolves from X-Forwarded-For because trustProxy is on.
        rateLimit: {
          max: env.RATE_LIMIT_MAX,
          timeWindow: env.RATE_LIMIT_WINDOW,
          keyGenerator: (req) => req.ip,
          errorResponseBuilder: (_req, ctx) => ({
            statusCode: 429,
            error: "daily_limit",
            message: `The eye has judged you ${ctx.max} times today. Come back tomorrow.`,
          }),
        },
      },
    },
    async (req, reply) => {
      const take = req.body.take.trim();
      const started = Date.now();

      try {
        const result = await runPipeline(take);
        const latencyMs = Date.now() - started;

        // Log out-of-band — never blocks or fails the response.
        void logVerdict({
          ...result,
          take,
          ipHash: hashIp(req.ip),
          latencyMs,
        }).catch((err) => req.log.warn({ err }, "supabase verdict log failed"));

        return reply.send({
          verdict: result.verdict,
          score: result.score,
          note: result.note,
          normalized: result.normalized,
        });
      } catch (err) {
        req.log.error({ err }, "verdict pipeline failed");
        return reply.code(502).send({
          error: "judge_unavailable",
          message: "The eye blinked. Try again in a moment.",
        });
      }
    },
  );
};
