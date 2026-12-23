import path from "node:path";
import { z } from "zod";
import type { MonarchSession } from "./session.ts";

export const HOMELAB_VAULT_ID = "v64ocnykdqju4ui6j6pua56xw4";
export const MONARCH_SESSION_ITEM_TITLE = "temporal-monarch-session";
export const MONARCH_SESSION_FIELD_LABEL = "session.json";
const MONARCH_SESSION_FIELD_ID = "session_json";

const OpItemSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string(),
});

const OpItemListSchema = z.array(OpItemSummarySchema);

export type OpCommandRunner = (input: {
  readonly args: readonly string[];
  readonly stdinText?: string | undefined;
}) => Promise<string>;

export type SyncMonarchSessionResult = {
  readonly action: "created" | "updated";
  readonly itemId: string;
  readonly title: string;
  readonly vaultId: string;
  readonly cookieCount: number;
};

export type SyncMonarchSessionOptions = {
  readonly vaultId?: string | undefined;
  readonly itemTitle?: string | undefined;
  readonly runOp?: OpCommandRunner | undefined;
};

export function buildOnePasswordItemPayload(
  session: MonarchSession,
  itemTitle = MONARCH_SESSION_ITEM_TITLE,
): string {
  return JSON.stringify({
    title: itemTitle,
    category: "API_CREDENTIAL",
    fields: [
      {
        id: MONARCH_SESSION_FIELD_ID,
        type: "CONCEALED",
        label: MONARCH_SESSION_FIELD_LABEL,
        value: JSON.stringify(session),
      },
    ],
  });
}

function defaultServiceAccountWrapperPath(): string {
  return path.join(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "..",
    "..",
    "scripts",
    "onepassword",
    "with-service-account.sh",
  );
}

async function resolveOpCommand(
  args: readonly string[],
): Promise<readonly string[]> {
  const hasServiceToken =
    Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] !== undefined &&
    Bun.env["OP_SERVICE_ACCOUNT_TOKEN"] !== "";

  if (!hasServiceToken && process.platform === "darwin") {
    const wrapperPath = defaultServiceAccountWrapperPath();
    if (await Bun.file(wrapperPath).exists()) {
      return ["bash", wrapperPath, "op", ...args];
    }
  }
  return ["op", ...args];
}

export async function runOpCli(input: {
  readonly args: readonly string[];
  readonly stdinText?: string | undefined;
}): Promise<string> {
  const command = await resolveOpCommand(input.args);
  const proc = Bun.spawn([...command], {
    stdin:
      input.stdinText === undefined ? "ignore" : new Response(input.stdinText),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const exitCode = await proc.exited;
  const stdout = await new Response(proc.stdout).text();
  if (exitCode !== 0) {
    const rawStderr = await new Response(proc.stderr).text();
    const stderr = rawStderr.trim();
    const label = input.args.slice(0, 2).join(" ");
    throw new Error(
      `1Password CLI "op ${label}" exited ${String(exitCode)}: ${stderr}`,
    );
  }
  return stdout;
}

export async function syncSessionToOnePassword(
  session: MonarchSession,
  options: SyncMonarchSessionOptions = {},
): Promise<SyncMonarchSessionResult> {
  const vaultId = options.vaultId ?? HOMELAB_VAULT_ID;
  const itemTitle = options.itemTitle ?? MONARCH_SESSION_ITEM_TITLE;
  const runOp = options.runOp ?? runOpCli;

  const listOutput = await runOp({
    args: ["item", "list", "--vault", vaultId, "--format", "json"],
  });
  const items = OpItemListSchema.parse(JSON.parse(listOutput));
  const existing = items.find((item) => item.title === itemTitle);
  const payload = buildOnePasswordItemPayload(session, itemTitle);

  if (existing !== undefined) {
    const editOutput = await runOp({
      args: [
        "item",
        "edit",
        existing.id,
        "--vault",
        vaultId,
        "--format",
        "json",
      ],
      stdinText: payload,
    });
    const edited = OpItemSummarySchema.parse(JSON.parse(editOutput));
    return {
      action: "updated",
      itemId: edited.id,
      title: edited.title,
      vaultId,
      cookieCount: session.cookies.length,
    };
  }

  const createOutput = await runOp({
    args: ["item", "create", "--vault", vaultId, "--format", "json", "-"],
    stdinText: payload,
  });
  const created = OpItemSummarySchema.parse(JSON.parse(createOutput));
  return {
    action: "created",
    itemId: created.id,
    title: created.title,
    vaultId,
    cookieCount: session.cookies.length,
  };
}
