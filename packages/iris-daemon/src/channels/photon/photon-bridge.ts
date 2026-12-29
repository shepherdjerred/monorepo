import { Spectrum } from "@spectrum-ts/core";
import { imessage } from "@spectrum-ts/imessage";
import type { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { handlePhotonSlashCommand } from "#src/channels/photon/photon-commands.ts";
import {
  isAllowedPhotonSender,
  maskPhoneOrHandle,
  sanitizePhotonError,
  type PhotonConnectionState,
  type PhotonStatusSnapshot,
} from "#src/channels/photon/photon-config.ts";
import {
  ingestInboundPhotonMedia,
  runPhotonSessionTurn,
  sendPhotonSafeMarkdown,
  type PhotonInboundMessage,
  type PhotonReplySpace,
} from "#src/channels/photon/photon-delivery.ts";
import { extractInboundPhotonContent } from "#src/channels/photon/photon-format.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { ApprovalBroker } from "#src/node/approval-broker.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const INITIAL_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 60_000;
const WATCHDOG_INTERVAL_MS = 60_000;
const WATCHDOG_STALE_MS = 5 * 60 * 1000;
const COLD_BOOT_GRACE_MS = 30_000;

export type PhotonConnectionHandle = {
  readonly messages: AsyncIterable<
    readonly [PhotonReplySpace, PhotonInboundMessage]
  >;
  readonly stop: () => Promise<void>;
};

export type PhotonConnector = (input: {
  readonly projectId: string;
  readonly projectSecret: string;
  readonly onHeartbeat: (phone: string) => void;
}) => Promise<PhotonConnectionHandle>;

async function ignoreAsync(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch {
    // Best-effort cleanup or read acknowledgement.
  }
}

async function defaultSpectrumConnector(input: {
  readonly projectId: string;
  readonly projectSecret: string;
  readonly onHeartbeat: (phone: string) => void;
}): Promise<PhotonConnectionHandle> {
  const app = await Spectrum({
    projectId: input.projectId,
    projectSecret: input.projectSecret,
    providers: [
      imessage.config({
        onHeartbeat: (hb) => {
          input.onHeartbeat(hb.phone);
        },
      }),
    ],
    telemetry: false,
    options: { logLevel: "error" },
  });
  return {
    messages: imessage(app).messages,
    stop: () => app.stop(),
  };
}

export class PhotonBridge {
  private readonly config: IrisDaemonConfig;
  private readonly store: FileSqliteSessionStore;
  private readonly runner: FreeHandGatewayRunner;
  private readonly broker: ApprovalBroker;
  private readonly connectFn: PhotonConnector;
  private readonly startedAtMs = Date.now();
  private readonly coldBoot: boolean;
  private state: PhotonConnectionState = "unconfigured";
  private assignedPhone: string | null = null;
  private activeSessionId = "home";
  private lastHeartbeatAt: string | null = null;
  private lastMessageAt: string | null = null;
  private lastActivityMs = 0;
  private lastError: string | null = null;
  private reconnectAttempts = 0;
  private stopped = false;
  private activeConn: PhotonConnectionHandle | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(options: {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly runner: FreeHandGatewayRunner;
    readonly broker: ApprovalBroker;
    readonly connect?: PhotonConnector;
  }) {
    this.config = options.config;
    this.store = options.store;
    this.runner = options.runner;
    this.broker = options.broker;
    this.connectFn = options.connect ?? defaultSpectrumConnector;
    this.coldBoot = this.store.photon.countSeen() === 0;
    const savedPhones = this.store.photon.listLinePhones();
    if (savedPhones[0] !== undefined) this.assignedPhone = savedPhones[0];
  }

  private isStopped(): boolean {
    return this.stopped;
  }

  isConfigured(): boolean {
    return (
      !this.config.fixtureMode &&
      this.config.photonProjectId !== "" &&
      this.config.photonProjectSecret !== "" &&
      this.config.photonOwners.length > 0
    );
  }

  getAssignedPhone(): string | null {
    return this.assignedPhone;
  }

  getStatus(): PhotonStatusSnapshot {
    return {
      state: this.state,
      assignedPhoneMasked: maskPhoneOrHandle(this.assignedPhone),
      activeSessionId: this.activeSessionId,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastMessageAt: this.lastMessageAt,
      lastError: this.lastError,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  start(): void {
    if (!this.isConfigured()) {
      this.state = "unconfigured";
      return;
    }
    this.stopped = false;
    this.startWatchdog();
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.state = "stopped";
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    const conn = this.activeConn;
    this.activeConn = null;
    if (conn !== null) {
      await ignoreAsync(() => conn.stop());
    }
    const loop = this.loopPromise;
    this.loopPromise = null;
    if (loop !== null) {
      await ignoreAsync(() => loop);
    }
  }

  private logError(error: unknown): void {
    const clean = sanitizePhotonError(error, [
      this.config.photonProjectSecret,
      this.config.photonProjectId,
    ]);
    this.lastError = clean;
    process.stderr.write(`[photon] ${clean}\n`);
  }

  private startWatchdog(): void {
    if (this.watchdogTimer !== null) return;
    this.watchdogTimer = setInterval(() => {
      if (this.isStopped() || this.state !== "connected") return;
      if (this.lastActivityMs === 0) return;
      if (Date.now() - this.lastActivityMs <= WATCHDOG_STALE_MS) return;
      this.lastError = "Watchdog detected stale Photon stream; reconnecting";
      process.stderr.write(`[photon] ${this.lastError}\n`);
      const conn = this.activeConn;
      if (conn !== null) {
        void ignoreAsync(() => conn.stop());
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  private async runConnectionOnce(): Promise<void> {
    const conn = await this.connectFn({
      projectId: this.config.photonProjectId,
      projectSecret: this.config.photonProjectSecret,
      onHeartbeat: (phone) => {
        this.lastHeartbeatAt = new Date().toISOString();
        this.lastActivityMs = Date.now();
        if (phone !== "") this.assignedPhone = phone;
      },
    });
    this.activeConn = conn;
    this.state = "connected";
    this.lastError = null;
    this.lastActivityMs = Date.now();
    this.reconnectAttempts = 0;
    process.stderr.write("[photon] Connected to Spectrum iMessage stream\n");

    try {
      for await (const [space, message] of conn.messages) {
        if (this.isStopped()) break;
        this.lastActivityMs = Date.now();
        try {
          await this.handleInboundMessage(space, message);
        } catch (error) {
          this.logError(error);
        }
      }
    } finally {
      await ignoreAsync(() => conn.stop());
      this.activeConn = null;
    }
  }

  private async runLoop(): Promise<void> {
    while (!this.isStopped()) {
      this.state = this.reconnectAttempts === 0 ? "connecting" : "reconnecting";
      try {
        await this.runConnectionOnce();
      } catch (error) {
        this.logError(error);
        this.activeConn = null;
      }
      if (this.isStopped()) break;
      const delayMs = Math.min(
        MAX_BACKOFF_MS,
        INITIAL_BACKOFF_MS * 2 ** Math.min(6, this.reconnectAttempts),
      );
      this.reconnectAttempts += 1;
      await Bun.sleep(delayMs);
    }
  }

  private resolveActiveSession(spaceId: string, linePhone: string): string {
    const existing = this.store.photon.getChannelState(spaceId);
    let sessionId = existing?.activeSessionId ?? "home";
    if (this.store.getSession(sessionId) === null) sessionId = "home";
    this.activeSessionId = sessionId;
    this.store.photon.setChannelState({
      spaceId,
      activeSessionId: sessionId,
      linePhone,
    });
    return sessionId;
  }

  private async maybeRunSlashCommand(options: {
    readonly space: PhotonReplySpace;
    readonly sessionId: string;
    readonly linePhone: string;
    readonly text: string;
  }): Promise<
    | { readonly stop: true }
    | {
        readonly stop: false;
        readonly sessionId: string;
        readonly promptText: string;
      }
  > {
    const cmdRes = await handlePhotonSlashCommand({
      text: options.text,
      currentSessionId: options.sessionId,
      irisPublicUrl: this.config.irisPublicUrl,
      defaultModelId: this.config.defaultDeepModel,
      store: this.store,
      runner: this.runner,
      broker: this.broker,
    });
    if (!cmdRes.handled) {
      return {
        stop: false,
        sessionId: options.sessionId,
        promptText: options.text,
      };
    }
    const nextId = cmdRes.nextSessionId ?? options.sessionId;
    if (cmdRes.nextSessionId !== undefined) {
      this.activeSessionId = nextId;
      this.store.photon.setChannelState({
        spaceId: options.space.id,
        activeSessionId: nextId,
        linePhone: options.linePhone,
      });
    }
    if (cmdRes.replyText !== undefined) {
      await sendPhotonSafeMarkdown(options.space, cmdRes.replyText);
    }
    if (cmdRes.forwardPrompt === undefined) return { stop: true };
    return {
      stop: false,
      sessionId: nextId,
      promptText: cmdRes.forwardPrompt,
    };
  }

  private admitInboundMessage(
    space: PhotonReplySpace,
    message: PhotonInboundMessage,
  ): string | null {
    if (message.direction !== "inbound") return null;
    if (space.type !== undefined && space.type !== "dm") return null;
    if (!isAllowedPhotonSender(message.sender?.id, this.config.photonOwners)) {
      return null;
    }
    const linePhone = space.phone ?? this.assignedPhone ?? "";
    if (linePhone !== "") this.assignedPhone = linePhone;
    if (!this.store.photon.markSeenIfNew(message.id, space.id)) return null;
    if (
      this.coldBoot &&
      message.timestamp.getTime() < this.startedAtMs - COLD_BOOT_GRACE_MS
    ) {
      return null;
    }
    return linePhone;
  }

  async handleInboundMessage(
    space: PhotonReplySpace,
    message: PhotonInboundMessage,
  ): Promise<void> {
    const linePhone = this.admitInboundMessage(space, message);
    if (linePhone === null) return;

    this.lastMessageAt = new Date().toISOString();
    await ignoreAsync(() => message.read());

    let sessionId = this.resolveActiveSession(space.id, linePhone);
    const extracted = extractInboundPhotonContent(message.content);
    if (extracted.text === "" && extracted.media.length === 0) return;

    let promptText = extracted.text;
    if (extracted.text.startsWith("/") && extracted.media.length === 0) {
      const cmdOutcome = await this.maybeRunSlashCommand({
        space,
        sessionId,
        linePhone,
        text: extracted.text,
      });
      if (cmdOutcome.stop) return;
      sessionId = cmdOutcome.sessionId;
      promptText = cmdOutcome.promptText;
    }

    const attachments = await ingestInboundPhotonMedia({
      store: this.store,
      sessionId,
      media: extracted.media,
    });
    if (promptText === "" && attachments.length === 0) return;

    void runPhotonSessionTurn({
      space,
      message,
      sessionId,
      promptText,
      attachments,
      irisPublicUrl: this.config.irisPublicUrl,
      store: this.store,
      runner: this.runner,
      onErrorLog: (error) => {
        this.logError(error);
      },
    });
  }
}
