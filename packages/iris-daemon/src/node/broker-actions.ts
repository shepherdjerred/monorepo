import type {
  ApprovalDecision,
  ApprovalPolicyRule,
  ApprovalRequest,
  ApprovalRisk,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";

const TEN_MINUTES_MS = 10 * 60 * 1000;

/** One chat grant covers every action of these kinds, not just the first. */
function chatGrantLabel(existing: ApprovalRequest): string {
  if (existing.kind === "mc_command")
    return "Allow live TSMC commands in this chat";
  if (existing.kind === "forum_write") return "Allow forum posts in this chat";
  if (existing.kind === "discord_write")
    return `Allow Discord messages as ${String(existing.details["identity"])} in this chat`;
  return existing.summary;
}

/** Public posts are granted per chat at most, never everywhere. */
const NEVER_ALWAYS_ALLOWED: ReadonlySet<ApprovalRequest["kind"]> = new Set([
  "discord_write",
  "forum_write",
]);

export function buildPolicyRuleFromDecision(
  existing: ApprovalRequest,
  decision:
    | "approve_once"
    | "approve_10m"
    | "approve_chat"
    | "always_allow"
    | "deny",
  nowIso: string,
): ApprovalPolicyRule | null {
  if (existing.details["allowTimedGrant"] === false) return null;
  if (
    decision !== "always_allow" &&
    decision !== "approve_chat" &&
    decision !== "approve_10m"
  ) {
    return null;
  }
  if (decision === "always_allow" && NEVER_ALWAYS_ALLOWED.has(existing.kind)) {
    return null;
  }
  const expiresAt =
    decision === "approve_10m"
      ? new Date(Date.now() + TEN_MINUTES_MS).toISOString()
      : undefined;
  const label =
    decision === "approve_chat" ? chatGrantLabel(existing) : existing.summary;
  return {
    id: `rule-${crypto.randomUUID().slice(0, 8)}`,
    kind: existing.kind,
    scopeKey: existing.scopeKey,
    ...(decision === "always_allow" ? {} : { sessionId: existing.sessionId }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    label,
    createdAt: nowIso,
  };
}

export function buildVaultDeniedRecord(approvalId: string): ApprovalRequest {
  const now = new Date().toISOString();
  return {
    id: approvalId,
    sessionId: "home",
    idempotencyKey: approvalId,
    kind: "vault_login",
    status: "denied",
    summary: "Vault request denied",
    scopeKey: approvalId,
    details: {},
    createdAt: now,
    resolvedAt: now,
    decision: "deny",
  };
}
import {
  buildRequestDescriptor,
  redactSecret,
  type ApprovalBrokerRequest,
  type SecretResolver,
  type SendMessageExecutor,
} from "#src/node/broker-executors.ts";
import {
  prepareSendEmailDescriptor,
  validateEmailRequest,
  type SendEmailExecutor,
} from "#src/node/email-sender.ts";
import {
  executeObsidianWrite,
  prepareObsidianWriteDescriptor,
  type ObsidianVaultRoots,
} from "#src/node/obsidian-writer.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

export type ApprovalDescriptor = {
  readonly kind: ApprovalRequest["kind"];
  readonly scopeKey: string;
  readonly summary: string;
  readonly risk?: ApprovalRisk;
  readonly details: Record<string, unknown>;
};

export async function resolveApprovalDescriptor(
  req: ApprovalBrokerRequest,
  obsidianVaultRoots: ObsidianVaultRoots,
  workspaceDir: string,
  extraAttachmentRoots: readonly string[] = [],
): Promise<
  | { readonly ok: true; readonly descriptor: ApprovalDescriptor }
  | { readonly ok: false; readonly response: BrokerResponse }
> {
  try {
    const descriptor =
      req.action === "obsidian_write"
        ? await prepareObsidianWriteDescriptor(req, obsidianVaultRoots)
        : req.action === "send_email"
          ? await prepareSendEmailDescriptor(
              req,
              workspaceDir,
              extraAttachmentRoots,
            )
          : buildRequestDescriptor(req);
    return { ok: true, descriptor };
  } catch (error) {
    return {
      ok: false,
      response: {
        ok: false,
        exitCode: 1,
        error:
          error instanceof Error ? error.message : "Invalid approval request",
      },
    };
  }
}

export async function runApprovedBrokerAction(options: {
  readonly req: ApprovalBrokerRequest;
  readonly approvalId: string;
  readonly decision: ApprovalDecision;
  readonly workspaceDir: string;
  readonly extraAttachmentRoots?: readonly string[];
  readonly obsidianVaultRoots: ObsidianVaultRoots;
  readonly resolveSecret: SecretResolver;
  readonly executeImessage: SendMessageExecutor;
  readonly executeEmail: SendEmailExecutor;
}): Promise<BrokerResponse> {
  const { req, approvalId, decision } = options;
  try {
    if (req.action === "credential_exec") {
      const secretValue = await options.resolveSecret(req.itemRef);
      const execOut = await spawnAndCapture(req.command, {
        cwd: req.cwd ?? options.workspaceDir,
        env: { ...Bun.env, [req.envVar]: secretValue },
      });
      return {
        ok: execOut.exitCode === 0,
        approvalId,
        decision,
        exitCode: execOut.exitCode,
        stdout: redactSecret(execOut.stdout, secretValue),
        stderr: redactSecret(execOut.stderr, secretValue),
      };
    }

    if (req.action === "obsidian_write") {
      const writeResult = await executeObsidianWrite(
        req,
        options.obsidianVaultRoots,
      );
      return {
        ok: true,
        approvalId,
        decision,
        exitCode: 0,
        stdout: `${JSON.stringify({ ok: true, ...writeResult })}\n`,
        stderr: "",
      };
    }

    if (req.action === "send_email") {
      const validated = await validateEmailRequest(
        req,
        options.workspaceDir,
        undefined,
        options.extraAttachmentRoots ?? [],
      );
      const emailResult = await options.executeEmail({
        to: validated.to,
        cc: validated.cc,
        bcc: validated.bcc,
        from: validated.from,
        subject: validated.subject,
        body: req.body,
        attachments: validated.attachments,
        dryRun: req.dryRun,
      });
      return {
        ok: emailResult.exitCode === 0,
        approvalId,
        decision,
        exitCode: emailResult.exitCode,
        stdout: emailResult.stdout,
        stderr: emailResult.stderr,
      };
    }

    const sendResult = await options.executeImessage({
      to: req.to,
      body: req.body,
      dryRun: req.dryRun,
    });
    return {
      ok: sendResult.exitCode === 0,
      approvalId,
      decision,
      exitCode: sendResult.exitCode,
      stdout: sendResult.stdout,
      stderr: sendResult.stderr,
    };
  } catch (error) {
    return {
      ok: false,
      approvalId,
      decision,
      error: error instanceof Error ? error.message : "Broker execution failed",
    };
  }
}
