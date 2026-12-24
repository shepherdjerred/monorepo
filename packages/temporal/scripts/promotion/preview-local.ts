import { chmod, mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { MockActivityEnvironment } from "@temporalio/testing";
import { z } from "zod/v4";
import { runPromotionAgent } from "#activities/promotion/agent.ts";
import { promotionManifest } from "#activities/promotion/manifest.ts";
import { promotionSecretTokens } from "#activities/promotion/redaction.ts";
import { memoryPromotionStore } from "#activities/promotion/test-support.ts";
import {
  readPromotionState,
  updatePromotionState,
  SolverBudgetSchema,
} from "#activities/promotion/store.ts";
import { PromotionLoginsSchema } from "#activities/promotion/logins.ts";
import {
  promotionStateSummary,
  PromotionManifestSchema,
} from "#shared/promotion/model.ts";
import { redactSecrets } from "#shared/redact.ts";
import { promotionDiagnosticKey } from "#activities/promotion/publication/diagnostic.ts";
import { mailmateEmailCodeReader } from "./mailmate-code.ts";

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    all: { type: "boolean" },
    inventory: { type: "string" },
    profile: { type: "string" },
    mailmate: { type: "boolean", default: false },
    "hosted-builtbybit": { type: "boolean", default: false },
  },
  allowPositionals: true,
});
if (values.all === true && positionals.length > 0)
  throw new Error("Choose --all or explicit target IDs");
const hostedBuiltByBit = values["hosted-builtbybit"];
if (
  hostedBuiltByBit &&
  (!values.mailmate ||
    values.all === true ||
    values.profile !== undefined ||
    values.inventory !== undefined ||
    positionals.length !== 1 ||
    positionals[0] !== "builtbybit")
)
  throw new Error("--hosted-builtbybit requires only --mailmate builtbybit");
const extra =
  values.inventory === undefined
    ? []
    : PromotionManifestSchema.parse(await Bun.file(values.inventory).json())
        .targets;
const inventory = PromotionManifestSchema.parse({
  ...promotionManifest,
  targets: [
    ...promotionManifest.targets,
    ...extra.filter((target) => {
      const existing = promotionManifest.targets.find(
        (item) => item.id === target.id,
      );
      if (existing === undefined) return true;
      if (JSON.stringify(existing) !== JSON.stringify(target))
        throw new Error(`Conflicting supplemental target: ${target.id}`);
      return false;
    }),
  ],
});
const ids =
  values.all === true
    ? inventory.targets
        .filter((target) => target.action !== "pending")
        .map((target) => target.id)
    : positionals;
const targets = ids.map((id) => {
  const target = inventory.targets.find((item) => item.id === id);
  if (target === undefined) throw new Error(`Unknown promotion target: ${id}`);
  return target;
});
const profile =
  values.profile === undefined
    ? undefined
    : z
        .string()
        .regex(/^[a-z0-9][\w-]{0,99}$/i)
        .parse(values.profile);
if (targets.length === 0)
  throw new Error(
    "Usage: bun packages/temporal/scripts/promotion/preview-local.ts <target> [target...]",
  );
if (Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] !== undefined)
  throw new Error(
    "Start with env -u OP_SERVICE_ACCOUNT_TOKEN after credential injection",
  );
Bun.env["TEMPORAL_NAMESPACE"] = "dev";
Bun.env["ENVIRONMENT"] = "development";
if (hostedBuiltByBit) {
  Bun.env["PINCHTAB_BASE_URL"] = "https://pinchtab.tailnet-1a49.ts.net";
  const token = Bun.env["STORM_PROMOTION_HOSTED_BROWSER_TOKEN"];
  if (token === undefined || token.length === 0 || token.startsWith("op://"))
    throw new Error("Inject the hosted PinchTab token through 1Password");
  Bun.env["PINCHTAB_TOKEN"] = token;
  delete Bun.env["STORM_PROMOTION_HOSTED_BROWSER_TOKEN"];
} else {
  const configPath =
    Bun.env["PINCHTAB_CONFIG"] ??
    path.join(homedir(), "Library/Application Support/pinchtab/config.json");
  const browser = z
    .object({
      server: z.object({
        port: z.coerce.number().int().min(1).max(65_535),
        token: z.string().min(1),
      }),
    })
    .parse(await Bun.file(configPath).json());
  Bun.env["PINCHTAB_BASE_URL"] =
    `http://127.0.0.1:${String(browser.server.port)}`;
  Bun.env["PINCHTAB_TOKEN"] = browser.server.token;
}
delete Bun.env["AGENT_PROVIDER_UID"];
const logins = PromotionLoginsSchema.parse(
  JSON.parse(z.string().min(1).parse(Bun.env["STORM_PROMOTION_LOGINS"])),
);
const tokens = [...promotionSecretTokens(logins)];
const privateEmailCodeReader = values.mailmate
  ? mailmateEmailCodeReader()
  : undefined;
const readEmailCode: typeof privateEmailCodeReader =
  privateEmailCodeReader === undefined
    ? undefined
    : async (request) => {
        const code = await privateEmailCodeReader(request);
        tokens.push(code);
        return code;
      };
const output = await mkdtemp(path.join(tmpdir(), "storm-promotion-preview-"));
await chmod(output, 0o700);
const results: unknown[] = [];
print(
  JSON.stringify({
    mode: "local-preview",
    browser: hostedBuiltByBit ? "hosted-builtbybit" : "local",
    output,
    temporalServer: false,
    publishing: false,
    paidSolver: true,
  }),
);

const store = memoryPromotionStore();
for (const target of targets) {
  const runId = crypto.randomUUID();
  const occurrenceId = `storm-promotion/${target.id}/${runId}`;
  const startedAt = new Date().toISOString();
  const state = await updatePromotionState(store, target.id, (current) => ({
    ...current,
    lock: { occurrenceId, acquiredAt: startedAt },
    lastOccurrenceId: occurrenceId,
  }));
  const environment = new MockActivityEnvironment({
    namespace: "dev",
    workflowExecution: { workflowId: `storm-promotion/${target.id}`, runId },
  });
  let lastProgress = 0;
  environment.on("heartbeat", () => {
    if (Date.now() - lastProgress < 30_000) return;
    lastProgress = Date.now();
    print(
      JSON.stringify({
        targetId: target.id,
        phase: "inspecting",
        elapsedSeconds: Math.floor((Date.now() - Date.parse(startedAt)) / 1000),
      }),
    );
  });
  let outcome: unknown;
  try {
    outcome = await environment.run(() =>
      runPromotionAgent({
        target,
        state,
        occurrenceId,
        mode: "preview",
        store,
        ...(profile === undefined ? {} : { browserProfile: profile }),
        ...(readEmailCode === undefined ? {} : { readEmailCode }),
      }),
    );
  } catch (error: unknown) {
    outcome = {
      error: redactSecrets(
        error instanceof Error ? error.message : String(error),
        tokens,
      ),
    };
    process.exitCode = 1;
  }
  const final = await readPromotionState(store, target.id);
  if (final.attempts.length > 0)
    throw new Error("Preview unexpectedly recorded a promotion effect");
  const months = [
    ...new Set([startedAt.slice(0, 7), new Date().toISOString().slice(0, 7)]),
  ];
  const budgets = await Promise.all(
    months.map((month) =>
      store.read(`solver/${month}.json`, SolverBudgetSchema),
    ),
  );
  const charges = budgets
    .flatMap((budget) => Object.values(budget?.value.charges ?? {}))
    .filter((charge) => charge.occurrenceId === occurrenceId);
  const solver = {
    reservations: charges.length,
    knownTasks: charges.filter((charge) => charge.taskId !== null).length,
    costMicrousd: charges.reduce(
      (total, charge) => total + (charge.chargedMicrousd ?? 0),
      0,
    ),
    unsettledMicrousd: charges
      .filter((charge) => charge.chargedMicrousd === null)
      .reduce((total, charge) => total + charge.reservedMicrousd, 0),
  };
  const diagnostic = await store.read(
    promotionDiagnosticKey(occurrenceId),
    z.unknown(),
  );
  const entry = {
    targetId: target.id,
    startedAt,
    completedAt: new Date().toISOString(),
    outcome,
    diagnostic: diagnostic?.value ?? null,
    state: promotionStateSummary(final),
    submissionAttempts: 0,
    paidSolverTasks: solver.knownTasks,
    solver,
  };
  const serialized = redactSecrets(JSON.stringify(entry, null, 2), tokens);
  const file = path.join(output, `${target.id}.json`);
  await Bun.write(file, serialized);
  await chmod(file, 0o600);
  results.push(JSON.parse(serialized));
  print(
    JSON.stringify({
      targetId: target.id,
      result: file,
      submissionAttempts: 0,
      paidSolverTasks: solver.knownTasks,
    }),
  );
}
const summaryPath = path.join(output, "summary.json");
await Bun.write(
  summaryPath,
  JSON.stringify({ mode: "local-preview", results }, null, 2),
);
await chmod(summaryPath, 0o600);
print(JSON.stringify({ complete: true, result: summaryPath }));
