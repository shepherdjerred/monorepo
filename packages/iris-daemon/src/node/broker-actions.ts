import type {
  ApprovalDecision,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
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
import {
  commandDirectory,
  type ApprovalDescriptor,
} from "#src/node/permissions/action-item.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

export async function resolveApprovalDescriptor(
  req: ApprovalBrokerRequest,
  obsidianVaultRoots: ObsidianVaultRoots,
  workspaceDir: string,
  extraAttachmentRoots: readonly string[] = [],
): Promise<
  | {
      readonly ok: true;
      readonly descriptor: ApprovalDescriptor;
      readonly easilyUndone: boolean;
    }
  | { readonly ok: false; readonly response: BrokerResponse }
> {
  try {
    if (req.action === "obsidian_write") {
      const { replacesNote, ...descriptor } =
        await prepareObsidianWriteDescriptor(req, obsidianVaultRoots);
      return { ok: true, descriptor, easilyUndone: !replacesNote };
    }
    const descriptor =
      req.action === "send_email"
        ? await prepareSendEmailDescriptor(
            req,
            workspaceDir,
            extraAttachmentRoots,
          )
        : buildRequestDescriptor(req);
    return { ok: true, descriptor, easilyUndone: false };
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
  /** Null for a note that is created or added to, which asks nobody. */
  readonly approval: {
    readonly approvalId: string;
    readonly decision: ApprovalDecision;
  } | null;
  readonly noteCopiesDir: string;
  readonly workspaceDir: string;
  readonly extraAttachmentRoots?: readonly string[];
  readonly obsidianVaultRoots: ObsidianVaultRoots;
  readonly resolveSecret: SecretResolver;
  readonly executeImessage: SendMessageExecutor;
  readonly executeEmail: SendEmailExecutor;
}): Promise<BrokerResponse> {
  const { req } = options;
  const approval = options.approval ?? {};
  try {
    if (req.action === "credential_exec") {
      const secretValue = await options.resolveSecret(req.itemRef);
      const execOut = await spawnAndCapture(req.command, {
        cwd: commandDirectory(req, options.workspaceDir),
        env: { ...Bun.env, [req.envVar]: secretValue },
      });
      return {
        ok: execOut.exitCode === 0,
        ...approval,
        exitCode: execOut.exitCode,
        stdout: redactSecret(execOut.stdout, secretValue),
        stderr: redactSecret(execOut.stderr, secretValue),
      };
    }

    if (req.action === "obsidian_write") {
      const writeResult = await executeObsidianWrite(
        req,
        options.obsidianVaultRoots,
        options.noteCopiesDir,
      );
      return {
        ok: true,
        ...approval,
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
        ...approval,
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
      ...approval,
      exitCode: sendResult.exitCode,
      stdout: sendResult.stdout,
      stderr: sendResult.stderr,
    };
  } catch (error) {
    return {
      ok: false,
      ...approval,
      error: error instanceof Error ? error.message : "Broker execution failed",
    };
  }
}
