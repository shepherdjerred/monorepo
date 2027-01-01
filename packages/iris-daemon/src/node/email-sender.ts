import { mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrokerRequest } from "@shepherdjerred/iris-protocol/approvals";
import {
  discoverObsidianVaultRoots,
  getObsidianVaultPaths,
} from "#src/node/obsidian-writer.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

export type SendEmailRequest = Extract<BrokerRequest, { action: "send_email" }>;

export type SendEmailExecutor = (input: {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly from?: string | undefined;
  readonly subject: string;
  readonly body: string;
  readonly attachments: readonly string[];
  readonly dryRun: boolean;
}) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;

const EMAIL_ADDR_RE =
  /^[^\s<>@,;:"()[\]]+@(?:[^\s<>@,;:"()[\].]+\.)+[^\s<>@,;:"()[\].]{2,}$/u;
const BODY_PREVIEW_LIMIT = 4000;

export const APPLE_MAIL_SEND_SCRIPT = `
on run argv
  set theFrom to item 1 of argv
  set theSubject to item 2 of argv
  set theBodyFile to item 3 of argv
  set theDryRun to item 4 of argv
  set theToRaw to item 5 of argv
  set theCcRaw to item 6 of argv
  set theBccRaw to item 7 of argv
  set theAttachRaw to item 8 of argv
  set theBody to read (POSIX file theBodyFile) as «class utf8»
  tell application "Mail"
    set newMsg to make new outgoing message with properties {subject:theSubject, content:theBody & return & return, visible:false}
    if theFrom is not "" then
      set sender of newMsg to theFrom
    end if
    tell newMsg
      repeat with addr in paragraphs of theToRaw
        if (addr as text) is not "" then
          make new to recipient at end of to recipients with properties {address:(addr as text)}
        end if
      end repeat
      repeat with addr in paragraphs of theCcRaw
        if (addr as text) is not "" then
          make new cc recipient at end of cc recipients with properties {address:(addr as text)}
        end if
      end repeat
      repeat with addr in paragraphs of theBccRaw
        if (addr as text) is not "" then
          make new bcc recipient at end of bcc recipients with properties {address:(addr as text)}
        end if
      end repeat
      repeat with attPath in paragraphs of theAttachRaw
        if (attPath as text) is not "" then
          make new attachment with properties {file name:(POSIX file (attPath as text))} at after the last paragraph
        end if
      end repeat
    end tell
    if theDryRun is "1" then
      delete newMsg
      return "dry-run ok"
    else
      send newMsg
      return "sent"
    end if
  end tell
end run
`;

function validateEmailAddress(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (/[\r\n\0]/u.test(trimmed) || !EMAIL_ADDR_RE.test(trimmed)) {
    throw new Error(`Invalid ${fieldName} email address: "${raw}"`);
  }
  return trimmed;
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function resolveAllowedAttachmentRoots(
  workspaceDir: string,
  homeDir = os.homedir(),
  extraRoots: readonly string[] = [],
): Promise<readonly string[]> {
  const discoveredVaults = await discoverObsidianVaultRoots(homeDir);
  const rawRoots = [
    workspaceDir,
    ...getObsidianVaultPaths(discoveredVaults),
    ...extraRoots,
  ];
  const resolved: string[] = [];
  for (const root of rawRoots) {
    resolved.push(await realpath(root).catch(() => path.resolve(root)));
  }
  return resolved;
}

async function validateAttachments(
  rawAttachments: readonly string[],
  workspaceDir: string,
  homeDir: string,
  extraRoots: readonly string[],
): Promise<readonly string[]> {
  if (rawAttachments.length === 0) return [];
  const allowedRoots = await resolveAllowedAttachmentRoots(
    workspaceDir,
    homeDir,
    extraRoots,
  );
  const attachments: string[] = [];
  for (const rawAtt of rawAttachments) {
    if (rawAtt.includes("\0") || rawAtt.includes("\n")) {
      throw new Error(`Invalid attachment path: "${rawAtt}"`);
    }
    const abs = path.resolve(workspaceDir, rawAtt);
    const real = await realpath(abs).catch(() => null);
    if (real === null) {
      throw new Error(`Attachment not found: "${rawAtt}"`);
    }
    const info = await stat(real);
    if (!info.isFile()) {
      throw new Error(`Attachment must be a file: "${rawAtt}"`);
    }
    if (!allowedRoots.some((root) => isInsideRoot(real, root))) {
      throw new Error(
        `Blocked attachment outside the workspace, this chat, $TMPDIR and Obsidian: "${rawAtt}"`,
      );
    }
    attachments.push(real);
  }
  return attachments;
}

export async function validateEmailRequest(
  req: SendEmailRequest,
  workspaceDir: string,
  homeDir = os.homedir(),
  extraAllowedRoots: readonly string[] = [],
): Promise<{
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly from: string | undefined;
  readonly subject: string;
  readonly attachments: readonly string[];
}> {
  if (/[\r\n\0]/u.test(req.subject)) {
    throw new Error(
      "Email subject must be a single line without control characters.",
    );
  }
  const subject = req.subject.trim();
  if (subject === "") {
    throw new Error("Email subject cannot be empty.");
  }
  const to = req.to.map((addr) => validateEmailAddress(addr, "recipient"));
  const cc = req.cc.map((addr) => validateEmailAddress(addr, "cc"));
  const bcc = req.bcc.map((addr) => validateEmailAddress(addr, "bcc"));
  const from =
    req.from === undefined
      ? undefined
      : validateEmailAddress(req.from, "sender");
  const attachments = await validateAttachments(
    req.attachments,
    workspaceDir,
    homeDir,
    extraAllowedRoots,
  );
  return { to, cc, bcc, from, subject, attachments };
}

export async function prepareSendEmailDescriptor(
  req: SendEmailRequest,
  workspaceDir: string,
  extraAllowedRoots: readonly string[] = [],
): Promise<{
  readonly kind: "send_email";
  readonly scopeKey: string;
  readonly scopeLabel: string;
  readonly summary: string;
  readonly onceOnly: boolean;
  readonly details: Record<string, unknown>;
}> {
  const validated = await validateEmailRequest(
    req,
    workspaceDir,
    os.homedir(),
    extraAllowedRoots,
  );
  // Everyone who gets it: approving Alex must not also cover a hidden Bcc.
  const recipientsKey = [
    ...new Set(
      [...validated.to, ...validated.cc, ...validated.bcc].map((addr) =>
        addr.toLowerCase(),
      ),
    ),
  ]
    .sort()
    .join(", ");
  const prefix = req.dryRun ? "Dry-run email" : "Send email";
  return {
    kind: "send_email",
    scopeKey: `email:${recipientsKey}`,
    scopeLabel: `Email to ${recipientsKey}`,
    onceOnly: false,
    summary: `${prefix} to ${validated.to.join(", ")} — ${validated.subject}`,
    details: {
      ...(validated.from === undefined ? {} : { from: validated.from }),
      to: validated.to,
      cc: validated.cc,
      bcc: validated.bcc,
      subject: validated.subject,
      bodyPreview: req.body.slice(0, BODY_PREVIEW_LIMIT),
      truncated: req.body.length > BODY_PREVIEW_LIMIT,
      attachments: validated.attachments.map((p) => path.basename(p)),
      dryRun: req.dryRun,
    },
  };
}

export async function defaultEmailExecutor(input: {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly from?: string | undefined;
  readonly subject: string;
  readonly body: string;
  readonly attachments: readonly string[];
  readonly dryRun: boolean;
}): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "iris-mail-"));
  const scriptPath = path.join(tmpDir, "send-mail.applescript");
  const bodyPath = path.join(tmpDir, "body.txt");
  try {
    await writeFile(scriptPath, APPLE_MAIL_SEND_SCRIPT, "utf8");
    await writeFile(bodyPath, input.body, "utf8");
    const res = await spawnAndCapture([
      "osascript",
      scriptPath,
      input.from ?? "",
      input.subject,
      bodyPath,
      input.dryRun ? "1" : "0",
      input.to.join("\n"),
      input.cc.join("\n"),
      input.bcc.join("\n"),
      input.attachments.join("\n"),
    ]);
    return res;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
