import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type {
  ApprovalRisk,
  BrokerRequest,
} from "@shepherdjerred/iris-protocol/approvals";
import type { ApprovalKind } from "@shepherdjerred/iris-protocol/approval-kinds";
import type { ActionItem } from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";

/** What a gate says about an action that needs approval. */
export type ApprovalDescriptor = {
  readonly kind: ApprovalKind;
  /** What a longer approval covers, and how to name that to a person. */
  readonly scopeKey: string;
  readonly scopeLabel: string;
  readonly summary: string;
  readonly risk?: ApprovalRisk;
  /** Drastic or hard to undo: ask every time. */
  readonly onceOnly: boolean;
  readonly reason?: string;
  readonly details: Record<string, unknown>;
};

const LABEL_LIMIT = 300;
const REASON_LIMIT = 500;
const MAX_PATH_LENGTH = 1024;
const MAX_HASHED_BYTES = 64 * 1024 * 1024;

export function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The path an argument such as `a.md`, `--file=a.md` or `@a.md` may name. */
function pathCandidates(arg: string): readonly string[] {
  const equals = arg.indexOf("=");
  return [arg, ...(equals === -1 ? [] : [arg.slice(equals + 1)])]
    .map((value) => value.replace(/^@/u, ""))
    .filter(
      (value) =>
        value !== "" &&
        value.length <= MAX_PATH_LENGTH &&
        !value.includes("\0"),
    );
}

const NotAFileSchema = z.object({
  code: z.enum(["ENOENT", "ENOTDIR", "ENAMETOOLONG"]),
});

/** Null for text that isn't a path. Anything else unreadable is refused. */
async function statNamed(filePath: string) {
  try {
    return await stat(filePath);
  } catch (error) {
    if (NotAFileSchema.safeParse(error).success) return null;
    throw error;
  }
}

async function hashFile(filePath: string): Promise<string | null> {
  const info = await statNamed(filePath);
  if (info?.isFile() !== true) return null;
  if (info.size > MAX_HASHED_BYTES) {
    return `${String(info.size)} bytes at ${String(info.mtimeMs)}`;
  }
  return sha256(await readFile(filePath));
}

/**
 * Hashes the files an action names, so that approving "send draft.md" doesn't
 * approve whatever `draft.md` says later.
 */
async function hashNamedFiles(
  args: readonly string[],
  cwd: string,
): Promise<readonly string[]> {
  const hashes: string[] = [];
  for (const candidate of args.flatMap((arg) => pathCandidates(arg))) {
    const hash = await hashFile(path.resolve(cwd, candidate));
    if (hash !== null) hashes.push(`${candidate}:${hash}`);
  }
  return hashes;
}

/** Where an approved command runs, which is also where its files are checked. */
export function commandDirectory(
  req: { readonly cwd?: string | undefined },
  workspaceDir: string,
): string {
  return path.resolve(workspaceDir, req.cwd ?? ".");
}

function describeSubject(req: BrokerRequest): {
  readonly subject: unknown;
  readonly files: readonly string[];
} {
  // Only what the action does, never which chat or tool call sends it.
  const {
    sessionId: _session,
    toolCallId: _call,
    idempotencyKey: _key,
    ...subject
  } = req;
  if (req.action === "host_cli") {
    return {
      subject: { action: req.action, tool: req.tool, args: req.args },
      files: req.args,
    };
  }
  return {
    subject,
    files:
      req.action === "send_email"
        ? req.attachments
        : req.action === "credential_exec"
          ? req.command
          : [],
  };
}

/** Identifies one exact action, so "once" can't be spent on another. */
export async function fingerprintRequest(
  req: BrokerRequest,
  workspaceDir: string,
): Promise<string> {
  const { subject, files } = describeSubject(req);
  const cwd =
    req.action === "credential_exec"
      ? commandDirectory(req, workspaceDir)
      : workspaceDir;
  return sha256(
    JSON.stringify({ subject, files: await hashNamedFiles(files, cwd) }),
  );
}

export async function toActionItem(
  descriptor: ApprovalDescriptor,
  req: BrokerRequest,
  cwd: string,
): Promise<ActionItem> {
  return {
    type: "action",
    kind: descriptor.kind,
    scopeKey: clip(descriptor.scopeKey, LABEL_LIMIT),
    scopeLabel: clip(descriptor.scopeLabel, LABEL_LIMIT),
    label: clip(descriptor.summary, LABEL_LIMIT),
    ...(descriptor.reason === undefined
      ? {}
      : { reason: clip(descriptor.reason, REASON_LIMIT) }),
    fingerprint: await fingerprintRequest(req, cwd),
    onceOnly: descriptor.onceOnly,
    details: {
      ...descriptor.details,
      ...(descriptor.risk === undefined ? {} : { risk: descriptor.risk }),
    },
  };
}
