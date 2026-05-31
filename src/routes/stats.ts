import type { FastifyPluginAsync } from "fastify";
import { getStats, getRecent } from "../lib/supabase";

// Small in-memory cache so the dashboard auto-refresh (and many viewers) don't
// hammer Supabase. Read-only data — staleness of a few seconds is fine.
const CACHE_MS = 15000;

let statsCache: { at: number; data: unknown } | null = null;
const recentCache = new Map<number, { at: number; data: unknown }>();

export const statsRoutes: FastifyPluginAsync = async (app) => {
  app.get("/stats", async (_req, reply) => {
    const now = Date.now();
    if (statsCache && now - statsCache.at < CACHE_MS) {
      return reply.send(statsCache.data);
    }
    try {
      const data = await getStats();
      statsCache = { at: now, data };
      return reply.send(data);
    } catch (err) {
      app.log.error({ err }, "stats failed");
      return reply.code(502).send({ error: "stats_unavailable" });
    }
  });

  app.get<{ Querystring: { limit?: string } }>("/recent", async (req, reply) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
    const now = Date.now();
    const cached = recentCache.get(limit);
    if (cached && now - cached.at < CACHE_MS) {
      return reply.send(cached.data);
    }
    try {
      const verdicts = await getRecent(limit);
      const data = { verdicts, updatedAt: new Date().toISOString() };
      recentCache.set(limit, { at: now, data });
      return reply.send(data);
    } catch (err) {
      app.log.error({ err }, "recent failed");
      return reply.code(502).send({ error: "recent_unavailable" });
    }
  });
};
