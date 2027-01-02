import { parseArgs } from "node:util";
import { parseSubcommandOrExitHelp } from "#src/cli/subcommand-help.ts";
import { ensureMasterKey } from "#src/vault/crypto.ts";
import { startVaultServer } from "#src/vault/server.ts";
import { VaultStore } from "#src/vault/store.ts";
import { defaultVaultPaths } from "#src/vault/types.ts";

async function runServe(): Promise<void> {
  const server = await startVaultServer();
  process.stderr.write(
    `iris-vault listening on web=${server.paths.webSocketPath} request=${server.paths.requestSocketPath} fill=${server.paths.fillSocketPath}\n`,
  );
  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

async function runHealth(): Promise<void> {
  const paths = defaultVaultPaths();
  const res = await fetch("http://vault.local/healthz", {
    unix: paths.webSocketPath,
    signal: AbortSignal.timeout(5000),
  });
  const text = await res.text();
  if (!res.ok) {
    process.stderr.write(
      `iris-vault unhealthy (${String(res.status)}): ${text}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`${text}\n`);
}

async function runBootstrapToken(ttlMinutes: number): Promise<void> {
  process.umask(0o077);
  const paths = defaultVaultPaths();
  const key = await ensureMasterKey(paths.masterKeyPath);
  const store = await VaultStore.open(paths.dbPath, key);
  try {
    const created = store.createBootstrapToken(ttlMinutes);
    const rpID = Bun.env["IRIS_VAULT_RP_ID"] ?? "jobs.tailnet-1a49.ts.net";
    process.stdout.write(
      `Bootstrap token (valid ${String(ttlMinutes)} min, single-use):\n${created.token}\n\nOpen https://${rpID}:8445/setup to enroll your first Passkey.\n`,
    );
  } finally {
    store.close();
  }
}

async function runResetEnrollment(wipeItems: boolean): Promise<void> {
  process.umask(0o077);
  const paths = defaultVaultPaths();
  const key = await ensureMasterKey(paths.masterKeyPath);
  const store = await VaultStore.open(paths.dbPath, key);
  try {
    store.resetEnrollment(wipeItems);
    const created = store.createBootstrapToken(15);
    const rpID = Bun.env["IRIS_VAULT_RP_ID"] ?? "jobs.tailnet-1a49.ts.net";
    process.stdout.write(
      `Enrollment reset${wipeItems ? " (vault items + sync tokens wiped)" : " (vault items preserved)"}.\nNew bootstrap token (valid 15 min, single-use):\n${created.token}\n\nOpen https://${rpID}:8445/setup to re-enroll a Passkey.\n`,
    );
  } finally {
    store.close();
  }
}

const USAGE_TEXT =
  "Usage: iris-vault <serve | health | bootstrap-token [--ttl 15] | reset-enrollment [--wipe]>";

async function main(): Promise<void> {
  const { sub, rest } = parseSubcommandOrExitHelp(
    process.argv.slice(2),
    "serve",
    USAGE_TEXT,
  );
  if (sub === "serve") {
    await runServe();
    return;
  }
  if (sub === "health") {
    await runHealth();
    return;
  }
  if (sub === "bootstrap-token") {
    const { values } = parseArgs({
      args: rest,
      options: { ttl: { type: "string", default: "15" } },
    });
    const ttl = Math.max(1, Math.min(60, Number(values.ttl) || 15));
    await runBootstrapToken(ttl);
    return;
  }
  if (sub === "reset-enrollment") {
    const { values } = parseArgs({
      args: rest,
      options: { wipe: { type: "boolean", default: false } },
    });
    await runResetEnrollment(values.wipe);
    return;
  }
  process.stderr.write(`${USAGE_TEXT}\n`);
  process.exit(2);
}

await main();
