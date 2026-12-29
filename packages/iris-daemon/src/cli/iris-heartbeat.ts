const port = Bun.env["IRIS_PORT"] ?? "8443";
const host = Bun.env["IRIS_HOST"] ?? "127.0.0.1";
const operatorLogin =
  (Bun.env["IRIS_OPERATOR_LOGINS"] ?? "shepherdjerred@gmail.com")
    .split(",")[0]
    ?.trim() ?? "shepherdjerred@gmail.com";

const USAGE_TEXT = "Usage: iris-heartbeat [--force]";
const rawArgs = new Set(Bun.argv.slice(2));
if (rawArgs.has("-h") || rawArgs.has("--help")) {
  process.stdout.write(`${USAGE_TEXT}\n`);
  process.exit(0);
}

const force = rawArgs.has("--force");

async function main(): Promise<void> {
  const url = `http://${host}:${port}/trpc/heartbeat.tick`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Tailscale-User-Login": operatorLogin,
    },
    body: JSON.stringify({ force }),
    signal: AbortSignal.timeout(180_000),
  });
  const body = await response.text();
  if (!response.ok) {
    process.stderr.write(
      `iris-heartbeat failed (HTTP ${String(response.status)}): ${body}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`${body}\n`);
}

await main();
