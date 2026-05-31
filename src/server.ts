import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { env, supabaseEnabled } from "./env";
import { verdictRoutes } from "./routes/verdict";
import { statsRoutes } from "./routes/stats";

const app = Fastify({
  // Railway terminates TLS and forwards via a proxy — trust it so req.ip is the
  // real client IP (needed for correct per-IP rate limiting).
  trustProxy: true,
  logger: {
    level: env.NODE_ENV === "production" ? "info" : "debug",
  },
});

// CORS — allow roscaeye.xyz (+ www), localhost/127.0.0.1 on any port, and any
// extra origins from ALLOWED_ORIGINS. No Origin header (curl, server-to-server)
// is allowed through.
function isAllowedOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return (
      hostname === "roscaeye.xyz" ||
      hostname === "www.roscaeye.xyz" ||
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      env.ALLOWED_ORIGINS.includes(origin)
    );
  } catch {
    return false;
  }
}

await app.register(cors, {
  origin(origin, cb) {
    if (!origin || isAllowedOrigin(origin)) return cb(null, true);
    cb(null, false);
  },
  methods: ["GET", "POST", "OPTIONS"],
  maxAge: 86400,
});

// Register rate-limit globally-off; the /verdict route opts in via its config.
await app.register(rateLimit, { global: false });

app.get("/", async () => ({
  service: "rosca-verdict",
  tagline: "the eye in the loop",
  endpoints: {
    verdict: "POST /verdict",
    stats: "GET /stats",
    recent: "GET /recent",
    health: "GET /health",
  },
}));

app.get("/health", async () => ({
  ok: true,
  service: "rosca-verdict",
  supabase: supabaseEnabled,
  ts: new Date().toISOString(),
}));

await app.register(verdictRoutes);
await app.register(statsRoutes);

try {
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  app.log.info(`The eye is open on :${env.PORT}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
