import os from "node:os";
import path from "node:path";
import { readIrisSecretsEnv } from "#src/config/paths.ts";

const port = Bun.env["IRIS_PORT"] ?? "8443";
const host = Bun.env["IRIS_HOST"] ?? "127.0.0.1";

const USAGE_TEXT = "Usage: iris-heartbeat [--force]";
const rawArgs = new Set(Bun.argv.slice(2));
if (rawArgs.has("-h") || rawArgs.has("--help")) {
  process.stdout.write(`${USAGE_TEXT}\n`);
  process.exit(0);
}

const force = rawArgs.has("--force");

async function resolveOperatorLogin(): Promise<string> {
  const fromEnv = Bun.env["IRIS_OPERATOR_LOGINS"]?.trim();
  let rawLogins = fromEnv ?? "";
  if (rawLogins === "") {
    const irisHome = Bun.env["IRIS_HOME"] ?? path.join(os.homedir(), ".iris");
    const secretEnv = await readIrisSecretsEnv(path.join(irisHome, "secrets"));
    rawLogins = secretEnv["IRIS_OPERATOR_LOGINS"] ?? "";
  }
  const first = rawLogins.split(",")[0]?.trim() ?? "";
  if (first === "") {
    throw new Error(
      "IRIS_OPERATOR_LOGINS must be set in the environment or ~/.iris/secrets/env",
    );
  }
  return first;
}

async function main(): Promise<void> {
  const operatorLogin = await resolveOperatorLogin();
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
