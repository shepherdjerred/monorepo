import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  BrokerResponse,
  HostCliTool,
} from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { GUARD_TOKEN_HEADER } from "#src/guard/app.ts";
import {
  GuardedToolSchema,
  GuardReplySchema,
  type GuardReply,
  type GuardRequest,
} from "#src/guard/protocol.ts";
import { validateHostCliRequest } from "#src/node/broker-executors.ts";
import type { HostCliRequest } from "#src/node/gates/gate-helpers.ts";
import type { PermissionGate } from "#src/node/permissions/permission-gate.ts";
import {
  readBrokerToken,
  type VaultSend,
} from "#src/node/permissions/vault-client.ts";

const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const ErrorSchema = z.object({ error: z.string().min(1) });
const OUTPUT_FLAG =
  /^(?<flag>-o|--out|--output|--out-dir)(?:=(?<value>.*))?$/su;

type GuardCommand = Pick<
  HostCliRequest,
  "tool" | "args" | "sessionId" | "toolCallId"
>;

export type GuardClient = {
  readonly send: (
    mode: GuardRequest["mode"],
    req: GuardCommand,
    isAutonomous: boolean,
  ) => Promise<GuardReply>;
};

/** The guard, or null while it isn't installed and this user has the credentials. */
export async function findGuard(
  config: Pick<IrisDaemonConfig, "guardTokenPath" | "guardSocketPath">,
  send: VaultSend = fetch,
): Promise<GuardClient | null> {
  const token = await readBrokerToken(config.guardTokenPath);
  if (token === null) return null;
  return {
    send: async (mode, req, isAutonomous) => {
      const body: GuardRequest = {
        mode,
        sessionId: req.sessionId,
        isAutonomous,
        tool: GuardedToolSchema.parse(req.tool),
        args: renameOutputs(req.args).args,
      };
      const res = await send("http://guard.local/v1/commands", {
        unix: config.guardSocketPath,
        method: "POST",
        headers: {
          [GUARD_TOKEN_HEADER]: token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        // Bun's own 5-minute limit would cut off a slow command.
        timeout: false,
        signal: AbortSignal.timeout(COMMAND_TIMEOUT_MS),
      });
      const reply: unknown = await res.json();
      if (!res.ok) throw new Error(ErrorSchema.parse(reply).error);
      return GuardReplySchema.parse(reply);
    },
  };
}

export function isGuardedTool(tool: HostCliTool): boolean {
  return GuardedToolSchema.safeParse(tool).success;
}

/**
 * The guard can't write to Iris's folders. It gets a plain name for each
 * output, and the daemon puts the file where the command said.
 */
function renameOutputs(args: readonly string[]): {
  readonly args: string[];
  readonly targets: ReadonlyMap<string, string>;
} {
  const targets = new Map<string, string>();
  const rename = (target: string): string => {
    const name = `output-${String(targets.size)}${path.extname(target)}`;
    targets.set(name, target);
    return name;
  };
  let isOutput = false;
  const renamed = args.map((arg) => {
    if (isOutput) {
      isOutput = false;
      return rename(arg);
    }
    const match = OUTPUT_FLAG.exec(arg)?.groups;
    if (match === undefined) return arg;
    const value = match["value"];
    isOutput = value === undefined;
    return value === undefined
      ? arg
      : `${match["flag"] ?? ""}=${rename(value)}`;
  });
  return { args: renamed, targets };
}

async function saveFiles(
  req: GuardCommand,
  files: Extract<GuardReply, { outcome: "done" }>["files"],
  workspaceDir: string,
): Promise<readonly string[]> {
  const { targets } = renameOutputs(req.args);
  const saved: string[] = [];
  for (const { name, base64 } of files) {
    const [first = "", ...rest] = name.split("/");
    const relative = path.join(targets.get(first) ?? first, ...rest);
    const file = path.resolve(workspaceDir, relative);
    await mkdir(path.dirname(file), { recursive: true });
    // Replaces a link instead of writing through it.
    if (req.args.includes("--force")) await rm(file, { force: true });
    await writeFile(file, Buffer.from(base64, "base64"), { flag: "wx" });
    saved.push(file);
  }
  return saved;
}

function refuse(error: string, extra: Partial<BrokerResponse> = {}) {
  return {
    ...extra,
    ok: false,
    exitCode: 1,
    stdout: "",
    stderr: `${error}\n`,
    error,
  } satisfies BrokerResponse;
}

/** Runs a command in the guard, asking the person first when it says to. */
export async function runInGuard(options: {
  readonly guard: GuardClient;
  readonly req: HostCliRequest;
  readonly isAutonomous: boolean;
  readonly permissions: PermissionGate;
  readonly workspaceDir: string;
  readonly outputRoots: readonly string[];
}): Promise<BrokerResponse> {
  const { guard, req, isAutonomous, workspaceDir } = options;
  const blocked = await validateHostCliRequest(
    req,
    workspaceDir,
    options.outputRoots,
  );
  if (blocked !== null) return refuse(blocked);

  let reply = await guard.send("run", req, isAutonomous);
  let asked: Partial<BrokerResponse> = {};
  if (reply.outcome === "needs_approval") {
    const { item } = reply;
    const answer = await options.permissions.askForTask(req, item.label, [
      item,
    ]);
    asked = { approvalId: answer.approvalId, decision: answer.decision };
    if (!answer.allowed) return refuse(answer.error, asked);
    reply = await guard.send("run", req, isAutonomous);
  }
  if (reply.outcome === "refused") return refuse(reply.reason, asked);
  if (reply.outcome !== "done") {
    return refuse(
      "What was approved changed before it ran, so it was stopped.",
      asked,
    );
  }
  const saved = await saveFiles(req, reply.files, workspaceDir);
  const note = saved.map((file) => `Saved ${file}\n`).join("");
  return {
    ...reply.response,
    stdout: `${reply.response.stdout ?? ""}${note}`,
    ...(reply.approval === null
      ? {}
      : { approvalId: reply.approval.id, decision: reply.approval.decision }),
    ...asked,
  };
}
