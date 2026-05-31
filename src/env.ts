import "dotenv/config";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(
      `Missing required env var ${name}. Copy .env.example to .env (local) or set it in Railway.`,
    );
  }
  return v;
}

export const env = {
  PORT: Number(process.env.PORT ?? 8080),
  NODE_ENV: process.env.NODE_ENV ?? "development",

  // Anthropic — required.
  ANTHROPIC_API_KEY: requireEnv("ANTHROPIC_API_KEY"),

  // Supabase — optional. If unset, verdict logging is skipped (no crash).
  SUPABASE_URL: process.env.SUPABASE_URL ?? "",
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",

  // Rate limit — 3 verdicts per IP per day by default.
  RATE_LIMIT_MAX: Number(process.env.RATE_LIMIT_MAX ?? 3),
  RATE_LIMIT_WINDOW: process.env.RATE_LIMIT_WINDOW ?? "1 day",

  // Extra CORS origins (comma-separated). roscaeye.xyz + localhost are always allowed.
  ALLOWED_ORIGINS: (process.env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  // Salt for hashing IPs before they touch the DB (privacy). Optional but recommended.
  IP_HASH_SALT: process.env.IP_HASH_SALT ?? "",
} as const;

export const supabaseEnabled = Boolean(
  env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY,
);
