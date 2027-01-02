import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { parseSubcommandOrExitHelp } from "#src/cli/subcommand-help.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";
import { OpRawItemSchema } from "#src/vault/op-blocklist.ts";
import {
  parseConcatenatedJsonObjects,
  type SyncFilterConfig,
  transformOpItem,
} from "#src/vault/op-filter.ts";
import type { SyncItemInput } from "#src/vault/types.ts";

const KEYCHAIN_SERVICE = "com.jerred.iris-vault-sync";
const KEYCHAIN_ACCOUNT = "sync-token";
const DEFAULT_VAULT_URL = "https://jobs.tailnet-1a49.ts.net:8445";
const BATCH_SIZE = 100;
const SYNC_TOKEN_RE = /iv_sync_[\w-]{32,}/u;

function extractSyncToken(raw: string): string | null {
  const match = SYNC_TOKEN_RE.exec(raw);
  return match === null ? null : match[0];
}

const SyncConfigFileSchema = z.object({
  vaultUrl: z.url().optional(),
  opVault: z.string().min(1).optional(),
  opVaults: z.array(z.string().min(1)).optional(),
  denyDomains: z.array(z.string()).optional(),
  allowDomains: z.array(z.string()).optional(),
  includeHighRisk: z.boolean().optional(),
  denyTags: z.array(z.string()).optional(),
});

const OpListItemSchema = z.object({
  id: z.string().min(1),
  category: z.string().optional(),
});

const runCmd = (argv: readonly string[], stdin?: string) =>
  spawnAndCapture(argv, stdin === undefined ? {} : { stdin });

async function readSyncConfig(): Promise<z.infer<typeof SyncConfigFileSchema>> {
  const cfgPath = path.join(os.homedir(), ".config", "iris-vault", "sync.json");
  try {
    const raw = await readFile(cfgPath, "utf8");
    return SyncConfigFileSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}

async function readKeychainToken(): Promise<string> {
  const res = await runCmd([
    "security",
    "find-generic-password",
    "-a",
    KEYCHAIN_ACCOUNT,
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
  ]);
  if (res.exitCode !== 0 || res.stdout.trim().length === 0) {
    throw new Error(
      "Sync token not found in macOS Keychain. Run `iris-vault-sync init-token` first.",
    );
  }
  const token = extractSyncToken(res.stdout);
  if (token === null) {
    throw new Error(
      "Stored Keychain entry is not a valid `iv_sync_...` token. Re-run `iris-vault-sync init-token` and paste the token from https://jobs.tailnet-1a49.ts.net:8445.",
    );
  }
  return token;
}

async function writeKeychainToken(raw: string): Promise<void> {
  const token = extractSyncToken(raw);
  if (token === null) {
    throw new Error(
      "No valid `iv_sync_...` token found in input. Paste the sync token created on https://jobs.tailnet-1a49.ts.net:8445.",
    );
  }
  const res = await runCmd([
    "security",
    "add-generic-password",
    "-U",
    "-a",
    KEYCHAIN_ACCOUNT,
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
    token,
  ]);
  if (res.exitCode !== 0) {
    throw new Error(`Failed to save token in Keychain: ${res.stderr.trim()}`);
  }
}

async function runInitToken(): Promise<void> {
  let raw: string;
  if (process.stdin.isTTY) {
    const rl = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      raw = await rl.question(
        "Paste the `iv_sync_...` token from https://jobs.tailnet-1a49.ts.net:8445 and press Enter: ",
      );
    } finally {
      rl.close();
    }
  } else {
    raw = await new Response(Bun.stdin.stream()).text();
  }
  await writeKeychainToken(raw);
  process.stdout.write(
    `Stored sync token securely in macOS Keychain (${KEYCHAIN_SERVICE}).\n`,
  );
}

async function fetchOpItems(opVault: string): Promise<unknown[]> {
  const listRes = await runCmd([
    "op",
    "item",
    "list",
    "--vault",
    opVault,
    "--categories",
    "Login,Credit Card,Identity",
    "--format",
    "json",
  ]);
  if (listRes.exitCode !== 0) {
    throw new Error(`op item list failed: ${listRes.stderr.trim()}`);
  }
  const summaries = z
    .array(OpListItemSchema)
    .parse(JSON.parse(listRes.stdout || "[]"));
  if (summaries.length === 0) return [];

  const fullItems: unknown[] = [];
  const totalBatches = Math.ceil(summaries.length / BATCH_SIZE);
  for (let i = 0; i < summaries.length; i += BATCH_SIZE) {
    const batchNum = Math.floor(i / BATCH_SIZE) + 1;
    const batch = summaries.slice(i, i + BATCH_SIZE);
    process.stderr.write(
      `Fetching batch ${String(batchNum)}/${String(totalBatches)} (${String(batch.length)} items)...\n`,
    );
    const stdin = batch.map((b) => JSON.stringify({ id: b.id })).join("\n");
    // Bun.spawn backs stdin with socketpair(AF_UNIX) (S_IFSOCK), whereas `op item get -`
    // checks os.Stdin for S_IFIFO (pipe). Pipe through `cat` in bash so `op` sees a real FIFO.
    const getRes = await runCmd(
      [
        "/bin/bash",
        "-e",
        "-o",
        "pipefail",
        "-c",
        'cat | op item get - --vault "$1" --reveal --format json',
        "_",
        opVault,
      ],
      `${stdin}\n`,
    );
    if (getRes.exitCode !== 0) {
      throw new Error(
        `op item get batch ${String(i)}..${String(i + batch.length)} failed (aborting without pruning): ${getRes.stderr.trim()}`,
      );
    }
    const parsedBatch = parseConcatenatedJsonObjects(getRes.stdout);
    if (parsedBatch.length !== batch.length) {
      throw new Error(
        `op item get returned ${String(parsedBatch.length)} items for batch of ${String(batch.length)} (aborting without pruning)`,
      );
    }
    fullItems.push(...parsedBatch);
  }
  return fullItems;
}

function resolveSyncOptions(
  args: string[],
  cfg: z.infer<typeof SyncConfigFileSchema>,
): {
  readonly vaults: readonly string[];
  readonly vaultUrl: string;
  readonly dryRun: boolean;
  readonly forcePrune: boolean;
  readonly filterCfg: SyncFilterConfig;
} {
  const { values } = parseArgs({
    args,
    options: {
      "dry-run": { type: "boolean", default: false },
      "force-prune": { type: "boolean", default: false },
      "include-high-risk": { type: "boolean", default: false },
      "allow-domain": { type: "string", multiple: true },
      vault: { type: "string", multiple: true },
      url: { type: "string" },
    },
  });
  const vaults =
    values.vault !== undefined && values.vault.length > 0
      ? values.vault
      : (cfg.opVaults ?? [cfg.opVault ?? "Personal"]);
  const vaultUrl = (values.url ?? cfg.vaultUrl ?? DEFAULT_VAULT_URL).replace(
    /\/+$/u,
    "",
  );
  const allowDomains = [
    ...(cfg.allowDomains ?? []),
    ...(values["allow-domain"] ?? []),
  ];
  const includeHighRisk =
    values["include-high-risk"] || cfg.includeHighRisk === true;
  const denyDomains = includeHighRisk ? [] : cfg.denyDomains;
  return {
    vaults,
    vaultUrl,
    dryRun: values["dry-run"],
    forcePrune: values["force-prune"],
    filterCfg: {
      ...(denyDomains === undefined ? {} : { denyDomains }),
      ...(allowDomains.length === 0 ? {} : { allowDomains }),
      ...(cfg.denyTags === undefined ? {} : { denyTags: cfg.denyTags }),
    },
  };
}

function filterOpItems(
  rawItems: readonly z.infer<typeof OpRawItemSchema>[],
  filterCfg: SyncFilterConfig,
): {
  readonly included: SyncItemInput[];
  readonly excludedCounts: Map<string, number>;
  readonly deniedDomainTitles: string[];
} {
  const included: SyncItemInput[] = [];
  const excludedCounts = new Map<string, number>();
  const deniedDomainTitles: string[] = [];

  for (const parsed of rawItems) {
    const outcome = transformOpItem(parsed, filterCfg);
    if (outcome.status === "include") {
      included.push(outcome.item);
      continue;
    }
    excludedCounts.set(
      outcome.reason,
      (excludedCounts.get(outcome.reason) ?? 0) + 1,
    );
    if (outcome.reason === "denied_domain") {
      const urls = (parsed.urls ?? [])
        .map((u) => u.href ?? "")
        .filter((u) => u.length > 0)
        .slice(0, 2)
        .join(", ");
      deniedDomainTitles.push(
        urls.length > 0 ? `${parsed.title} (${urls})` : parsed.title,
      );
    }
  }
  return { included, excludedCounts, deniedDomainTitles };
}

async function runSync(args: string[]): Promise<void> {
  const opts = resolveSyncOptions(args, await readSyncConfig());
  const rawById = new Map<string, z.infer<typeof OpRawItemSchema>>();
  for (const opVault of opts.vaults) {
    process.stderr.write(
      `Reading Login, Credit Card, and Identity items from 1Password vault "${opVault}"...\n`,
    );
    for (const rawObj of await fetchOpItems(opVault)) {
      const parsed = OpRawItemSchema.parse(rawObj);
      rawById.set(parsed.id, parsed);
    }
  }
  const rawItems = [...rawById.values()];
  const { included, excludedCounts, deniedDomainTitles } = filterOpItems(
    rawItems,
    opts.filterCfg,
  );

  const byKind = { login: 0, card: 0, identity: 0 };
  for (const it of included) byKind[it.kind] += 1;
  const excludedSummary = [...excludedCounts.entries()]
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(", ");

  process.stdout.write(
    `Filtered ${String(rawItems.length)} 1Password items -> syncing ${String(included.length)} (logins=${String(byKind.login)}, cards=${String(byKind.card)}, identities=${String(byKind.identity)}); excluded: ${excludedSummary || "none"}\n`,
  );
  if (deniedDomainTitles.length > 0) {
    process.stdout.write(
      `Excluded by default financial/gov deny-list (${String(deniedDomainTitles.length)}): ${deniedDomainTitles.join("; ")}\n` +
        "  Tip: pass --allow-domain <domain> (repeatable) or --include-high-risk, or set allowDomains/includeHighRisk in ~/.config/iris-vault/sync.json\n",
    );
  }
  if (opts.dryRun) {
    process.stdout.write("Dry run complete — nothing uploaded.\n");
    return;
  }

  const syncToken = await readKeychainToken();
  const res = await fetch(`${opts.vaultUrl}/api/sync`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${syncToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      items: included,
      forcePrune: opts.forcePrune,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Vault sync failed (HTTP ${String(res.status)}): ${text}`);
  }
  process.stdout.write(`Sync succeeded: ${text}\n`);
}

const USAGE_TEXT =
  "Usage: iris-vault-sync <init-token | sync [--dry-run] [--force-prune] [--vault Name] [--allow-domain example.com] [--include-high-risk] [--url https://...]>";

async function main(): Promise<void> {
  const { sub, rest } = parseSubcommandOrExitHelp(
    process.argv.slice(2),
    "sync",
    USAGE_TEXT,
  );
  if (sub === "init-token") {
    await runInitToken();
    return;
  }
  if (sub === "sync") {
    await runSync(rest);
    return;
  }
  process.stderr.write(`${USAGE_TEXT}\n`);
  process.exit(2);
}

await main();
