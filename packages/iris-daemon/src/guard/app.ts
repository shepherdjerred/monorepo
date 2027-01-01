import { lstat, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { HostCliTool } from "@shepherdjerred/iris-protocol/approvals";
import { Hono } from "hono";
import { findGuardRefusal } from "#src/guard/policy.ts";
import {
  GuardRequestSchema,
  type GuardReply,
  type GuardRequest,
} from "#src/guard/protocol.ts";
import type { HostCliExecutor } from "#src/node/broker-executors.ts";
import { DISCORD_GATE } from "#src/node/gates/discord-gate.ts";
import { FORUM_GATE } from "#src/node/gates/forum-gate.ts";
import type {
  HostCliGate,
  HostCliRequest,
} from "#src/node/gates/gate-helpers.ts";
import { MC_GATE } from "#src/node/gates/mc-gate.ts";
import { HA_GATE } from "#src/node/ha-gate.ts";
import { toActionItem } from "#src/node/permissions/action-item.ts";
import { decisionFor } from "#src/node/permissions/permission-gate.ts";
import type { PermissionVault } from "#src/node/permissions/vault-client.ts";
import { verifySecretToken } from "#src/vault/crypto.ts";

const GATES: Readonly<Record<GuardRequest["tool"], HostCliGate>> = {
  mc: MC_GATE,
  discord: DISCORD_GATE,
  "storm-forum": FORUM_GATE,
  ha: HA_GATE,
};

export const GUARD_TOKEN_HEADER = "x-iris-guard-token";
/** No file here can match a word in a command, so none changes its identity. */
const EMPTY_DIR = "/var/empty";
const MAX_FILE_BYTES = 64 * 1024 * 1024;

/** Runs a command in the given folder. */
export type GuardExecutor = (
  req: HostCliRequest,
  cwd: string,
) => ReturnType<HostCliExecutor>;

/** What the command left in its folder. Links are ignored, never followed. */
async function collectFiles(dir: string) {
  const files: { name: string; base64: string }[] = [];
  let total = 0;
  for (const name of await readdir(dir, { recursive: true })) {
    const file = path.join(dir, name);
    const info = await lstat(file);
    if (!info.isFile()) continue;
    total += info.size;
    if (total > MAX_FILE_BYTES) {
      throw new Error("The downloaded files are larger than 64 MB");
    }
    const data = await readFile(file);
    files.push({ name, base64: data.toString("base64") });
  }
  return files;
}

/**
 * Holds the Minecraft, Discord, forum and Home Assistant credentials and runs
 * those tools. It judges each command and asks the vault itself, so nothing
 * Iris's daemon says can turn into an approval.
 */
export function createGuardApp(options: {
  readonly token: string;
  readonly vault: Pick<PermissionVault, "usePermission">;
  readonly execute: GuardExecutor;
  readonly workDir: string;
}): Hono {
  const { vault, execute, workDir } = options;

  async function inOwnFolder<Result>(
    use: (dir: string) => Promise<Result>,
  ): Promise<Result> {
    const dir = await mkdtemp(path.join(workDir, "run-"));
    try {
      return await use(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function run(
    req: HostCliRequest,
    approval: Extract<GuardReply, { outcome: "done" }>["approval"],
  ): Promise<GuardReply> {
    return inOwnFolder(async (dir) => ({
      outcome: "done",
      response: await execute(req, dir),
      approval,
      files: await collectFiles(dir),
    }));
  }

  async function handle(request: GuardRequest): Promise<GuardReply> {
    const refusal = findGuardRefusal(request);
    if (refusal !== null) return { outcome: "refused", reason: refusal };
    const tool: HostCliTool = request.tool;
    const req: HostCliRequest = {
      action: "host_cli",
      sessionId: request.sessionId,
      idempotencyKey: crypto.randomUUID(),
      tool,
      args: request.args,
    };
    const gate = GATES[request.tool];
    const judged = await gate.classify(req, {
      workspaceDir: EMPTY_DIR,
      extraAllowedRoots: [],
      execute: (lookup) => inOwnFolder((dir) => execute(lookup, dir)),
    });
    if (judged.decision === "deny") {
      return { outcome: "refused", reason: judged.reason };
    }
    if (
      request.isAutonomous &&
      (judged.decision === "require_approval" ||
        judged.blockedOnHeartbeat === true)
    ) {
      return { outcome: "refused", reason: gate.autonomousError };
    }
    if (judged.decision === "allow") {
      return request.mode === "describe"
        ? { outcome: "allowed" }
        : run(req, null);
    }
    const item = await toActionItem(judged.descriptor, req, EMPTY_DIR);
    if (request.mode === "describe") return { outcome: "needs_approval", item };
    const permission = await vault.usePermission({
      chatId: request.sessionId,
      scopeKey: item.scopeKey,
      fingerprint: item.fingerprint,
      onceOnly: item.onceOnly,
    });
    return permission === null
      ? { outcome: "needs_approval", item }
      : run(req, { id: permission.id, decision: decisionFor(permission) });
  }

  const app = new Hono();
  app.onError((error, c) => c.json({ error: error.message }, 400));
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.use("/v1/*", async (c, next) =>
    (await verifySecretToken(c.req.header(GUARD_TOKEN_HEADER), options.token))
      ? next()
      : c.json({ error: "Unauthorized guard token" }, 401),
  );
  app.post("/v1/commands", async (c) =>
    c.json(await handle(GuardRequestSchema.parse(await c.req.json()))),
  );
  return app;
}
