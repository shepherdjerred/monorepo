import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";

import type {
  AlertLedgerRepository,
  AlertmanagerPort,
  HomeAssistantPort,
  MailPort,
  OpenAlertCounts,
  PreviewPort,
  RetentionResult,
} from "#application/ports";
import {
  AlertListInputSchema,
  AlertDetailInputSchema,
  AlertmanagerWebhookSchema,
  EventListInputSchema,
  JsonObjectSchema,
  PreviewInputSchema,
  SummaryInputSchema,
  type AlertDetail,
  type AlertDetailInput,
  type AlertListInput,
  type AlertListResponse,
  type EventListInput,
  type EventListResponse,
  type PreviewInput,
  type Previews,
  type Summary,
  type SummaryInput,
  type SystemStatus,
} from "#shared/schema";
import { addDuration, type Clock } from "#shared/time";

const SNAPSHOT_MISSING_GRACE_NS = 300_000_000_000n;
const RAW_RETENTION = Temporal.Duration.from({ hours: 90 * 24 });
/**
 * Snapshot runs back system status and alert liveness, which read only the
 * latest runs; a day of history is enough to inspect recent reconciliation.
 */
const SNAPSHOT_RUN_RETENTION = Temporal.Duration.from({ hours: 24 });
const OUTBOX_MAX_BACKOFF_SECONDS = 3600;
const JsonTextSchema = z.string().transform((text, context) => {
  try {
    return JsonObjectSchema.parse(JSON.parse(text) as unknown);
  } catch (error) {
    context.addIssue({
      code: "custom",
      message:
        error instanceof z.ZodError
          ? z.prettifyError(error)
          : "Invalid JSON body",
    });
    return z.NEVER;
  }
});

export type AlertServiceOptions = {
  repository: AlertLedgerRepository;
  alertmanager: AlertmanagerPort;
  mail: MailPort;
  homeAssistant?: HomeAssistantPort | null;
  previews: PreviewPort;
  clock: Clock;
  emailEnabled: boolean;
  reportTemporalAlerts?: (
    payload: z.infer<typeof AlertmanagerWebhookSchema>,
  ) => Promise<void>;
};

export class AlertService {
  readonly #repository: AlertLedgerRepository;
  readonly #alertmanager: AlertmanagerPort;
  readonly #mail: MailPort;
  readonly #homeAssistant: HomeAssistantPort | null;
  readonly #previews: PreviewPort;
  readonly #clock: Clock;
  readonly #emailEnabled: boolean;
  readonly #reportTemporalAlerts: AlertServiceOptions["reportTemporalAlerts"];
  #haDrainTail: Promise<void> = Promise.resolve();

  constructor(options: AlertServiceOptions) {
    this.#repository = options.repository;
    this.#alertmanager = options.alertmanager;
    this.#mail = options.mail;
    this.#homeAssistant = options.homeAssistant ?? null;
    this.#previews = options.previews;
    this.#clock = options.clock;
    this.#emailEnabled = options.emailEnabled;
    this.#reportTemporalAlerts = options.reportTemporalAlerts;
  }

  #triggerHomeAssistantDrain(): void {
    if (this.#homeAssistant === null) return;
    void this.#drainHomeAssistantInBackground();
  }

  async #reportAlerts(
    payload: z.infer<typeof AlertmanagerWebhookSchema>,
  ): Promise<void> {
    try {
      await this.#reportTemporalAlerts?.(payload);
    } catch {
      console.error("temporal_alert_errors_delivery_failed");
    }
  }

  async #drainHomeAssistantInBackground(): Promise<void> {
    try {
      await this.drainHomeAssistantOutbox();
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          message: "homeassistant_outbox_drain_failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  async ingestWebhook(rawBody: string): Promise<{
    deliveryId: string;
    opened: number;
    resolved: number;
    emailQueued: boolean;
  }> {
    const rawPayload = JsonTextSchema.parse(rawBody);
    const payload = AlertmanagerWebhookSchema.parse(rawPayload);
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(rawBody);
    const receivedAtNs = this.#clock.now().epochNanoseconds;
    const result = await this.#repository.ingestWebhook({
      payload,
      rawPayload,
      payloadHash: hasher.digest("hex"),
      receivedAtNs,
      rawExpiresAtNs: addDuration(receivedAtNs, RAW_RETENTION),
      emailEnabled: this.#emailEnabled,
    });
    this.#triggerHomeAssistantDrain();
    void this.#reportAlerts(payload);
    return result;
  }

  async reconcile(): Promise<{
    active: number;
    opened: number;
    resolved: number;
  }> {
    const startedAtNs = this.#clock.now().epochNanoseconds;
    try {
      const alerts = await this.#alertmanager.activeAlerts();
      const completedAtNs = this.#clock.now().epochNanoseconds;
      const result = await this.#repository.reconcileSnapshot({
        alerts,
        startedAtNs,
        completedAtNs,
        missingGraceNs: SNAPSHOT_MISSING_GRACE_NS,
      });
      this.#triggerHomeAssistantDrain();
      return result;
    } catch (error) {
      const completedAtNs = this.#clock.now().epochNanoseconds;
      const message = error instanceof Error ? error.message : String(error);
      await this.#repository.recordSnapshotFailure(
        startedAtNs,
        completedAtNs,
        message,
      );
      throw error;
    }
  }

  listAlerts(input: AlertListInput): Promise<AlertListResponse> {
    const parsed = AlertListInputSchema.safeParse(input);
    if (!parsed.success) throw parsed.error;
    return this.#repository.listAlerts(parsed.data);
  }

  getAlert(input: AlertDetailInput): Promise<AlertDetail | null> {
    const parsed = AlertDetailInputSchema.safeParse(input);
    if (!parsed.success) throw parsed.error;
    return this.#repository.getAlert(parsed.data);
  }

  listEvents(input: EventListInput): Promise<EventListResponse> {
    const parsed = EventListInputSchema.safeParse(input);
    if (!parsed.success) throw parsed.error;
    return this.#repository.listEvents(parsed.data);
  }

  summary(input?: SummaryInput): Promise<Summary> {
    if (input === undefined) return this.#repository.summary(undefined);
    const parsed = SummaryInputSchema.safeParse(input);
    if (!parsed.success) throw parsed.error;
    return this.#repository.summary(parsed.data);
  }

  openCounts(): Promise<OpenAlertCounts> {
    return this.#repository.openCounts();
  }

  async databaseReady(): Promise<boolean> {
    try {
      await this.#repository.checkDatabase();
      return true;
    } catch {
      return false;
    }
  }

  async systemStatus(): Promise<SystemStatus> {
    const status = await this.#repository.systemStatus(
      this.#emailEnabled,
      this.#clock.now().epochNanoseconds,
    );
    const grafanaHealthy = await this.#previews.health().catch(() => false);
    return { ...status, grafana: grafanaHealthy ? "ok" : "error" };
  }

  async previews(input: PreviewInput): Promise<Previews> {
    const parsed = PreviewInputSchema.safeParse(input);
    if (!parsed.success) throw parsed.error;
    const alert = await this.#repository.getAlert({
      id: parsed.data.id,
      limit: 1,
    });
    if (alert === null) throw new AlertNotFoundError(parsed.data.id);
    return this.#previews.previews(parsed.data, alert);
  }

  async drainEmailOutbox(limit = 10): Promise<number> {
    if (!this.#emailEnabled) return 0;
    const nowNs = this.#clock.now().epochNanoseconds;
    const messages = await this.#repository.claimPendingEmails(
      nowNs,
      limit,
      nowNs,
    );
    for (const message of messages) {
      try {
        await this.#mail.send(message);
        await this.#repository.markEmailSent({
          id: message.id,
          sendClaimId: message.sendClaimId,
          sentAtNs: this.#clock.now().epochNanoseconds,
        });
      } catch (error) {
        const failedAtNs = this.#clock.now().epochNanoseconds;
        const exponent = Math.min(message.attemptCount, 16);
        const delaySeconds = Math.min(
          30 * 2 ** exponent,
          OUTBOX_MAX_BACKOFF_SECONDS,
        );
        await this.#repository.markEmailFailed({
          id: message.id,
          sendClaimId: message.sendClaimId,
          failedAtNs,
          nextAttemptAtNs: addDuration(failedAtNs, {
            seconds: delaySeconds,
          }),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return messages.length;
  }

  async drainHomeAssistantOutbox(limit = 10): Promise<number> {
    if (this.#homeAssistant === null) return 0;
    const previous = this.#haDrainTail;
    let release: (() => void) | undefined;
    this.#haDrainTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.#drainHomeAssistantBatch(limit);
    } finally {
      release?.();
    }
  }

  async #drainHomeAssistantBatch(limit: number): Promise<number> {
    if (this.#homeAssistant === null) return 0;
    const nowNs = this.#clock.now().epochNanoseconds;
    const items = await this.#repository.claimPendingHomeAssistantNotifications(
      nowNs,
      limit,
      nowNs,
    );
    for (const item of items) {
      try {
        await this.#homeAssistant.send(item.notification);
        await this.#repository.markHomeAssistantSent({
          id: item.id,
          sendClaimId: item.sendClaimId,
          sentAtNs: this.#clock.now().epochNanoseconds,
        });
      } catch (error) {
        const failedAtNs = this.#clock.now().epochNanoseconds;
        const exponent = Math.min(item.attemptCount, 16);
        const delaySeconds = Math.min(
          30 * 2 ** exponent,
          OUTBOX_MAX_BACKOFF_SECONDS,
        );
        await this.#repository.markHomeAssistantFailed({
          id: item.id,
          sendClaimId: item.sendClaimId,
          failedAtNs,
          nextAttemptAtNs: addDuration(failedAtNs, {
            seconds: delaySeconds,
          }),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return items.length;
  }

  purgeExpiredRecords(): Promise<RetentionResult> {
    const now = this.#clock.now();
    return this.#repository.purgeExpiredRecords({
      nowNs: now.epochNanoseconds,
      snapshotRunCutoffNs: now.subtract(SNAPSHOT_RUN_RETENTION)
        .epochNanoseconds,
    });
  }

  disconnect(): Promise<void> {
    return this.#repository.disconnect();
  }
}

export class AlertNotFoundError extends Error {
  constructor(id: string) {
    super(`Alert occurrence not found: ${id}`);
    this.name = "AlertNotFoundError";
  }
}
