// apps/mobile/app.config.ts imports this path. Upstream's loads the root `.env*` files for its
// public services (Clerk, the relay, OTLP). The phone configures no public service, so the app
// config sees the process environment only.
export function loadRepoEnv(): Record<string, string | undefined> {
  return { ...process.env };
}
