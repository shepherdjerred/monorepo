import { chmod, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  BrokerRequest,
  BrokerResponse,
  HostCliTool,
} from "@shepherdjerred/iris-protocol/approvals";
import { isAutonomousHeartbeatCall } from "#src/brain/delegate-runner.ts";
import {
  readIrisSecretsEnv,
  type IrisDaemonConfig,
} from "#src/config/paths.ts";
import {
  resolveApprovalDescriptor,
  runApprovedBrokerAction,
} from "#src/node/broker-actions.ts";
import {
  defaultHostCliExecutor,
  defaultImessageExecutor,
  defaultSecretResolver,
  type ApprovalBrokerRequest,
  type DelegateExecutor,
  type HostCliExecutor,
  type SecretResolver,
  type SendMessageExecutor,
} from "#src/node/broker-executors.ts";
import {
  handleChatMetaBrokerRequest,
  type StartChatTurnFn,
} from "#src/node/chat-meta/chat-meta-handler.ts";
import {
  defaultEmailExecutor,
  type SendEmailExecutor,
} from "#src/node/email-sender.ts";
import {
  discoverObsidianVaultRoots,
  getObsidianVaultPaths,
  type ObsidianVaultRoots,
} from "#src/node/obsidian-writer.ts";
import { DISCORD_GATE } from "#src/node/gates/discord-gate.ts";
import { FORUM_GATE } from "#src/node/gates/forum-gate.ts";
import {
  runGatedHostCli,
  type GateContext,
  type HostCliGate,
  type HostCliRequest,
} from "#src/node/gates/gate-helpers.ts";
import { MC_GATE } from "#src/node/gates/mc-gate.ts";
import { HA_GATE } from "#src/node/ha-gate.ts";
import { toActionItem } from "#src/node/permissions/action-item.ts";
import { PermissionGate } from "#src/node/permissions/permission-gate.ts";
import { requestTaskApproval } from "#src/node/permissions/task-request.ts";
import {
  createPermissionVault,
  type PermissionVault,
} from "#src/node/permissions/vault-client.ts";
import { TRACKER_GATE } from "#src/node/tracker-gate.ts";
import { executeVaultBrokerRequest } from "#src/node/vault-broker.ts";
import {
  findGuard,
  isGuardedTool,
  runInGuard,
  type GuardClient,
} from "#src/guard/client.ts";
import { handleBrokerHttp } from "#src/node/broker-http.ts";
import { ExecTokenRegistry } from "#src/node/sandbox/exec-tokens.ts";
import { sandboxDirs } from "#src/node/sandbox/seatbelt-profile.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

/** Tools with commands that need approval. The others only read. */
const GATES: Readonly<Partial<Record<HostCliTool, HostCliGate>>> = {
  ha: HA_GATE,
  mc: MC_GATE,
  discord: DISCORD_GATE,
  "storm-forum": FORUM_GATE,
  tracker: TRACKER_GATE,
};

export class ApprovalBroker {
  private readonly config: IrisDaemonConfig;
  private readonly store: FileSqliteSessionStore;
  private readonly resolveSecret: SecretResolver;
  private readonly executeImessage: SendMessageExecutor;
  private readonly executeEmail: SendEmailExecutor;
  private readonly executeDelegate: DelegateExecutor | undefined;
  private readonly startChatTurn: StartChatTurnFn | undefined;
  private readonly executeHostCli: HostCliExecutor;
  private readonly obsidianVaultRootsOverride: ObsidianVaultRoots | undefined;
  readonly permissions: PermissionGate;
  private readonly isAutonomousCall: (toolCallId?: string) => boolean;
  private readonly execTokens: ExecTokenRegistry;
  private readonly findGuard: () => Promise<GuardClient | null>;
  private server: ReturnType<typeof Bun.serve> | null = null;

  constructor(options: {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly resolveSecret?: SecretResolver;
    readonly executeImessage?: SendMessageExecutor;
    readonly executeEmail?: SendEmailExecutor;
    readonly executeDelegate?: DelegateExecutor;
    readonly startChatTurn?: StartChatTurnFn;
    readonly executeHostCli?: HostCliExecutor;
    readonly obsidianVaultRoots?: ObsidianVaultRoots;
    readonly getActiveMessageId?: (sessionId: string) => string | undefined;
    readonly isAutonomousCall?: (toolCallId?: string) => boolean;
    readonly execTokens?: ExecTokenRegistry;
    readonly permissionVault?: PermissionVault;
    readonly findGuard?: () => Promise<GuardClient | null>;
  }) {
    this.config = options.config;
    this.store = options.store;
    this.resolveSecret = options.resolveSecret ?? defaultSecretResolver;
    this.executeImessage =
      options.executeImessage ??
      ((input) => defaultImessageExecutor(input, this.config.irisHome));
    this.executeEmail = options.executeEmail ?? defaultEmailExecutor;
    this.executeDelegate = options.executeDelegate;
    this.startChatTurn = options.startChatTurn;
    this.execTokens = options.execTokens ?? new ExecTokenRegistry();
    this.obsidianVaultRootsOverride = options.obsidianVaultRoots;
    this.permissions = new PermissionGate({
      vault: options.permissionVault ?? createPermissionVault(options.config),
      store: options.store,
      getActiveMessageId: options.getActiveMessageId,
    });
    this.findGuard = options.findGuard ?? (() => findGuard(this.config));
    this.isAutonomousCall =
      options.isAutonomousCall ?? isAutonomousHeartbeatCall;
    this.executeHostCli =
      options.executeHostCli ??
      ((req) =>
        defaultHostCliExecutor(req, this.config.workspaceDir, {
          irisHome: this.config.irisHome,
          secretsDir: this.config.secretsDir,
          outputRoots: this.sandboxRoots(req.sessionId),
        }));
  }

  /** Folders besides the workspace that this chat's commands can write to. */
  private sandboxRoots(sessionId: string): readonly string[] {
    const { tmp } = sandboxDirs(this.config.irisHome);
    return this.store.getSession(sessionId) === null
      ? [tmp]
      : [tmp, this.store.getSessionDir(sessionId)];
  }

  async start(): Promise<void> {
    await rm(this.config.brokerSocketPath, { force: true });
    this.server = Bun.serve({
      unix: this.config.brokerSocketPath,
      fetch: async (request, server) => {
        server.timeout(request, 0);
        return handleBrokerHttp(request, this.execTokens, (req) =>
          this.handleBrokerRequest(req),
        );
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
    const isAutonomous = this.isAutonomousCall(req.toolCallId);
    if (req.action === "chat_meta") {
      return handleChatMetaBrokerRequest(
        {
          config: this.config,
          store: this.store,
          callerSessionId: req.sessionId,
          startChatTurn: this.startChatTurn,
          isAutonomous,
          asJson: req.json,
        },
        req.request,
      );
    }
    if (req.action === "approve_task") {
      return requestTaskApproval({
        req,
        isAutonomous,
        permissions: this.permissions,
        gates: GATES,
        context: this.gateContext(req.sessionId),
        guard: await this.findGuard(),
      });
    }
    if (req.action === "vault_request") {
      return executeVaultBrokerRequest({
        config: this.config,
        gate: this.permissions,
        req,
        isAutonomous,
      });
    }
    return this.handleOwnAction(req, isAutonomous);
  }

  /** Notes, messages, email and credentials, which the daemon does itself. */
  private async handleOwnAction(
    req: ApprovalBrokerRequest,
    isAutonomous: boolean,
  ): Promise<BrokerResponse> {
    const { workspaceDir, irisHome } = this.config;
    const obsidianVaultRoots =
      req.action === "obsidian_write" || req.action === "send_email"
        ? await this.resolveObsidianVaultRoots()
        : {};
    const extraRoots = [
      ...this.sandboxRoots(req.sessionId),
      ...getObsidianVaultPaths(obsidianVaultRoots),
    ];
    const described = await resolveApprovalDescriptor(
      req,
      obsidianVaultRoots,
      workspaceDir,
      extraRoots,
    );
    if (!described.ok) return described.response;

    const run = {
      workspaceDir,
      noteCopiesDir: path.join(irisHome, "note-copies"),
      extraAttachmentRoots: extraRoots,
      obsidianVaultRoots,
      resolveSecret: this.resolveSecret,
      executeImessage: this.executeImessage,
      executeEmail: this.executeEmail,
    };
    if (!isAutonomous && described.easilyUndone) {
      return runApprovedBrokerAction({
        ...run,
        // A note that appears in the meantime must not be replaced unasked.
        req:
          req.action === "obsidian_write" && req.mode === "overwrite"
            ? { ...req, mode: "create" }
            : req,
        approval: null,
      });
    }

    const asked = await this.permissions.authorize(req, {
      isAutonomous,
      buildItem: () => toActionItem(described.descriptor, req, workspaceDir),
    });
    if (!asked.allowed) {
      return { ...asked, ok: false, exitCode: 1 };
    }
    return runApprovedBrokerAction({ ...run, req, approval: asked });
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

  private gateContext(sessionId: string): GateContext {
    return {
      workspaceDir: this.config.workspaceDir,
      extraAllowedRoots: this.sandboxRoots(sessionId),
      execute: this.executeHostCli,
    };
  }

  private async handleHostCliRequest(
    req: HostCliRequest,
  ): Promise<BrokerResponse> {
    const gate = GATES[req.tool];
    if (gate === undefined) return this.executeHostCli(req);
    const isAutonomous = this.isAutonomousCall(req.toolCallId);
    const guard = isGuardedTool(req.tool) ? await this.findGuard() : null;
    if (guard !== null) {
      return runInGuard({
        guard,
        req,
        isAutonomous,
        permissions: this.permissions,
        workspaceDir: this.config.workspaceDir,
        outputRoots: this.sandboxRoots(req.sessionId),
      });
    }
    return runGatedHostCli({
      req,
      gate,
      context: this.gateContext(req.sessionId),
      isAutonomous,
      authorize: (descriptor) =>
        this.permissions.authorize(req, {
          isAutonomous,
          buildItem: () =>
            toActionItem(descriptor, req, this.config.workspaceDir),
        }),
    });
  }
}
