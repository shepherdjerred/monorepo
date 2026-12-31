import { chmod, rm } from "node:fs/promises";
import os from "node:os";
import {
  ApprovalRequestSchema,
  BrokerRequestSchema,
  type ApprovalDecision,
  type ApprovalRequest,
  type BrokerRequest,
  type BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import { isAutonomousHeartbeatCall } from "#src/brain/delegate-runner.ts";
import {
  readIrisSecretsEnv,
  type IrisDaemonConfig,
} from "#src/config/paths.ts";
import {
  buildPolicyRuleFromDecision,
  buildVaultDeniedRecord,
  resolveApprovalDescriptor,
  runApprovedBrokerAction,
  type ApprovalDescriptor,
} from "#src/node/broker-actions.ts";
import {
  defaultHostCliExecutor,
  defaultImessageExecutor,
  defaultSecretResolver,
  type DelegateExecutor,
  type HostCliExecutor,
  type SecretResolver,
  type SendMessageExecutor,
} from "#src/node/broker-executors.ts";
import {
  defaultEmailExecutor,
  type SendEmailExecutor,
} from "#src/node/email-sender.ts";
import {
  discoverObsidianVaultRoots,
  getObsidianVaultPaths,
  type ObsidianVaultRoots,
} from "#src/node/obsidian-writer.ts";
import { runGatedDiscordHostCli } from "#src/node/gates/discord-gate.ts";
import { runGatedForumHostCli } from "#src/node/gates/forum-gate.ts";
import { runGatedMcHostCli } from "#src/node/gates/mc-gate.ts";
import { runGatedHaHostCli } from "#src/node/ha-gate.ts";
import { runGatedTrackerHostCli } from "#src/node/tracker-gate.ts";
import {
  denyVaultApproval,
  executeVaultBrokerRequest,
  listPendingVaultApprovals,
} from "#src/node/vault-broker.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

export class ApprovalBroker {
  private readonly config: IrisDaemonConfig;
  private readonly store: FileSqliteSessionStore;
  private readonly resolveSecret: SecretResolver;
  private readonly executeImessage: SendMessageExecutor;
  private readonly executeEmail: SendEmailExecutor;
  private readonly executeDelegate: DelegateExecutor | undefined;
  private readonly executeHostCli: HostCliExecutor;
  private readonly obsidianVaultRootsOverride: ObsidianVaultRoots | undefined;
  private readonly getActiveMessageId:
    | ((sessionId: string) => string | undefined)
    | undefined;
  private readonly isAutonomousCall: (toolCallId?: string) => boolean;
  private readonly waiters = new Map<
    string,
    (decision: ApprovalDecision) => void
  >();
  private server: ReturnType<typeof Bun.serve> | null = null;

  constructor(options: {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly resolveSecret?: SecretResolver;
    readonly executeImessage?: SendMessageExecutor;
    readonly executeEmail?: SendEmailExecutor;
    readonly executeDelegate?: DelegateExecutor;
    readonly executeHostCli?: HostCliExecutor;
    readonly obsidianVaultRoots?: ObsidianVaultRoots;
    readonly getActiveMessageId?: (sessionId: string) => string | undefined;
    readonly isAutonomousCall?: (toolCallId?: string) => boolean;
  }) {
    this.config = options.config;
    this.store = options.store;
    this.resolveSecret = options.resolveSecret ?? defaultSecretResolver;
    this.executeImessage =
      options.executeImessage ??
      ((input) => defaultImessageExecutor(input, this.config.irisHome));
    this.executeEmail = options.executeEmail ?? defaultEmailExecutor;
    this.executeDelegate = options.executeDelegate;
    this.obsidianVaultRootsOverride = options.obsidianVaultRoots;
    this.getActiveMessageId = options.getActiveMessageId;
    this.isAutonomousCall =
      options.isAutonomousCall ?? isAutonomousHeartbeatCall;
    this.executeHostCli =
      options.executeHostCli ??
      ((req) =>
        defaultHostCliExecutor(req, this.config.workspaceDir, {
          irisHome: this.config.irisHome,
          secretsDir: this.config.secretsDir,
        }));
  }

  async start(): Promise<void> {
    await rm(this.config.brokerSocketPath, { force: true });
    this.server = Bun.serve({
      unix: this.config.brokerSocketPath,
      fetch: async (request, server) => {
        server.timeout(request, 0);
        return this.handleHttp(request);
      },
    });
    await chmod(this.config.brokerSocketPath, 0o600);
  }

  async stop(): Promise<void> {
    if (this.server !== null) {
      await this.server.stop(true);
      this.server = null;
    }
    await rm(this.config.brokerSocketPath, { force: true });
  }

  async listPendingApprovals(): Promise<ApprovalRequest[]> {
    const [local, vault] = await Promise.all([
      Promise.resolve(this.store.approvals.listPendingApprovals()),
      listPendingVaultApprovals(this.config, this.store.approvals),
    ]);
    return [...vault, ...local];
  }

  async resolveApproval(
    approvalId: string,
    decision: Exclude<ApprovalDecision, "expired">,
  ): Promise<ApprovalRequest> {
    if (decision === "deny" && approvalId.startsWith("req_")) {
      const ok = await denyVaultApproval(this.config, approvalId);
      if (!ok) throw new Error(`Failed to deny vault request ${approvalId}`);
      return buildVaultDeniedRecord(approvalId);
    }
    const existing = this.store.approvals.getApproval(approvalId);
    if (existing === null) throw new Error(`Unknown approval: ${approvalId}`);
    const now = new Date().toISOString();
    const updated: ApprovalRequest = {
      ...existing,
      status: decision === "deny" ? "denied" : "approved",
      decision,
      resolvedAt: now,
    };
    this.store.approvals.saveApproval(updated);
    await this.store.approvals.appendAudit(updated, decision);

    const newRule = buildPolicyRuleFromDecision(existing, decision, now);
    if (newRule !== null) {
      this.store.approvals.savePolicyRule(newRule);
    }

    if (this.store.getSession(existing.sessionId) !== null) {
      await this.store.appendEvent({
        seq: this.store.nextSeq(existing.sessionId),
        eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
        sessionId: existing.sessionId,
        timestamp: now,
        type: "approval_resolved",
        approvalId,
        ...(existing.toolCallId === undefined
          ? {}
          : { toolCallId: existing.toolCallId }),
        decision,
        scopeKey: existing.scopeKey,
      });
    }

    const waiter = this.waiters.get(approvalId);
    if (waiter !== undefined) {
      this.waiters.delete(approvalId);
      waiter(decision);
    }
    return updated;
  }

  private async requestOperatorApproval(
    req: {
      readonly sessionId: string;
      readonly toolCallId?: string | undefined;
      readonly idempotencyKey: string;
    },
    approvalId: string,
    descriptor: ApprovalDescriptor,
  ): Promise<ApprovalDecision> {
    const allowRuleMatch = descriptor.details["allowTimedGrant"] !== false;
    const matchedRule = allowRuleMatch
      ? this.store.approvals.findPolicyRule(
          descriptor.kind,
          descriptor.scopeKey,
          req.sessionId,
        )
      : null;
    if (matchedRule !== null) {
      if (matchedRule.expiresAt !== undefined) return "approve_10m";
      return matchedRule.sessionId === undefined
        ? "always_allow"
        : "approve_chat";
    }
    const now = new Date().toISOString();
    const record = ApprovalRequestSchema.parse({
      id: approvalId,
      sessionId: req.sessionId,
      ...(req.toolCallId === undefined ? {} : { toolCallId: req.toolCallId }),
      idempotencyKey: req.idempotencyKey,
      kind: descriptor.kind,
      status: "pending",
      summary: descriptor.summary,
      scopeKey: descriptor.scopeKey,
      ...(descriptor.risk === undefined ? {} : { risk: descriptor.risk }),
      details: descriptor.details,
      createdAt: now,
    });
    this.store.approvals.saveApproval(record);

    if (this.store.getSession(req.sessionId) !== null) {
      await this.store.appendEvent({
        seq: this.store.nextSeq(req.sessionId),
        eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
        sessionId: req.sessionId,
        timestamp: now,
        type: "approval_requested",
        approvalId,
        ...(req.toolCallId === undefined ? {} : { toolCallId: req.toolCallId }),
        kind: descriptor.kind,
        summary: descriptor.summary,
        scopeKey: descriptor.scopeKey,
        details: descriptor.details,
      });
    }

    return this.waitForDecision(record);
  }

  async handleBrokerRequest(req: BrokerRequest): Promise<BrokerResponse> {
    if (req.action === "delegate_ask") {
      if (this.executeDelegate === undefined) {
        return { ok: false, error: "Sub-agent delegation is not configured" };
      }
      return this.executeDelegate(req);
    }
    if (req.action === "host_cli") {
      return this.handleHostCliRequest(req);
    }
    if (req.action === "vault_request") {
      return executeVaultBrokerRequest({
        config: this.config,
        store: this.store,
        req,
        messageId: this.getActiveMessageId?.(req.sessionId),
      });
    }

    const obsidianVaultRoots =
      req.action === "obsidian_write" || req.action === "send_email"
        ? await this.resolveObsidianVaultRoots()
        : {};
    const extraRoots = [
      ...(this.store.getSession(req.sessionId) === null
        ? []
        : [this.store.getSessionDir(req.sessionId)]),
      ...getObsidianVaultPaths(obsidianVaultRoots),
    ];
    const described = await resolveApprovalDescriptor(
      req,
      obsidianVaultRoots,
      this.config.workspaceDir,
      extraRoots,
    );
    if (!described.ok) return described.response;

    const approvalId = `apr-${crypto.randomUUID().slice(0, 8)}`;
    const decision = await this.requestOperatorApproval(
      req,
      approvalId,
      described.descriptor,
    );

    if (decision === "deny" || decision === "expired") {
      return {
        ok: false,
        approvalId,
        decision,
        error: `Request ${decision} by operator`,
      };
    }

    return runApprovedBrokerAction({
      req,
      approvalId,
      decision,
      workspaceDir: this.config.workspaceDir,
      extraAttachmentRoots: extraRoots,
      obsidianVaultRoots,
      resolveSecret: this.resolveSecret,
      executeImessage: this.executeImessage,
      executeEmail: this.executeEmail,
    });
  }

  private async resolveObsidianVaultRoots(): Promise<ObsidianVaultRoots> {
    if (this.obsidianVaultRootsOverride !== undefined) {
      return this.obsidianVaultRootsOverride;
    }
    const secretEnv = await readIrisSecretsEnv(this.config.secretsDir);
    return discoverObsidianVaultRoots(os.homedir(), {
      ...secretEnv,
      ...Bun.env,
    });
  }

  private handleHostCliRequest(
    req: Extract<BrokerRequest, { action: "host_cli" }>,
  ): Promise<BrokerResponse> {
    const shared = {
      req,
      isAutonomous: this.isAutonomousCall(req.toolCallId),
      requestApproval: (approvalId: string, descriptor: ApprovalDescriptor) =>
        this.requestOperatorApproval(req, approvalId, descriptor),
      execute: this.executeHostCli,
    };
    if (req.tool === "ha") return runGatedHaHostCli(shared);
    if (req.tool === "mc") return runGatedMcHostCli(shared);
    if (req.tool === "discord") return runGatedDiscordHostCli(shared);
    if (req.tool === "storm-forum") return runGatedForumHostCli(shared);
    if (req.tool !== "tracker") return this.executeHostCli(req);
    const extraAllowedRoots =
      this.store.getSession(req.sessionId) === null
        ? []
        : [this.store.getSessionDir(req.sessionId)];
    return runGatedTrackerHostCli({
      ...shared,
      workspaceDir: this.config.workspaceDir,
      extraAllowedRoots,
    });
  }

  private waitForDecision(record: ApprovalRequest): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(record.id);
        const expired: ApprovalRequest = {
          ...record,
          status: "expired",
          decision: "expired",
          resolvedAt: new Date().toISOString(),
        };
        this.store.approvals.saveApproval(expired);
        void this.store.approvals.appendAudit(expired, "expired");
        resolve("expired");
      }, APPROVAL_TIMEOUT_MS);

      this.waiters.set(record.id, (decision) => {
        clearTimeout(timer);
        resolve(decision);
      });
    });
  }

  private async handleHttp(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      return Response.json(
        { ok: false, error: "Method not allowed" },
        { status: 405 },
      );
    }
    try {
      const body: unknown = await request.json();
      const parsed = BrokerRequestSchema.safeParse(body);
      if (!parsed.success) {
        return Response.json(
          { ok: false, error: parsed.error.message },
          { status: 400 },
        );
      }
      const response = await this.handleBrokerRequest(parsed.data);
      return Response.json(response, { status: response.ok ? 200 : 403 });
    } catch (error) {
      return Response.json(
        {
          ok: false,
          error: error instanceof Error ? error.message : "Invalid request",
        },
        { status: 400 },
      );
    }
  }
}
