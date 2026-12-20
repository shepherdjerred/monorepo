import type { DigestKind } from "@shepherdjerred/ops-model/digest.ts";
import type {
  FacetByKey,
  FacetKey,
  OpsFacets,
} from "@shepherdjerred/ops-model/facets.ts";
import type {
  ChangeEvent,
  Snapshot,
} from "@shepherdjerred/ops-model/snapshot.ts";

import type { AlertLedgerChange } from "#domain/ops-changes";
import type {
  ChangeView,
  CursorConsumer,
  DigestReport,
} from "#shared/ops-schema";
import type {
  AlertDetail,
  AlertDetailInput,
  AlertListInput,
  AlertListResponse,
  AlertmanagerSnapshotAlert,
  AlertmanagerWebhook,
  EventListInput,
  EventListResponse,
  PreviewInput,
  Previews,
  Summary,
  SummaryInput,
  SystemStatus,
  JsonObject,
} from "#shared/schema";

export type IngestWebhookInput = {
  payload: AlertmanagerWebhook;
  rawPayload: JsonObject;
  payloadHash: string;
  receivedAtNs: bigint;
  rawExpiresAtNs: bigint;
  emailEnabled: boolean;
};

export type IngestWebhookResult = {
  deliveryId: string;
  opened: number;
  resolved: number;
  emailQueued: boolean;
};

export type ReconcileSnapshotInput = {
  alerts: readonly AlertmanagerSnapshotAlert[];
  startedAtNs: bigint;
  completedAtNs: bigint;
  missingGraceNs: bigint;
};

export type ReconcileSnapshotResult = {
  active: number;
  opened: number;
  resolved: number;
};

export type RetentionInput = {
  /** Webhook deliveries whose raw retention expired by now are deleted. */
  nowNs: bigint;
  /** Snapshot runs completed before this instant are deleted. */
  snapshotRunCutoffNs: bigint;
};

export type RetentionResult = {
  webhookDeliveries: number;
  snapshotRuns: number;
};

export type PendingEmail = {
  id: string;
  messageId: string;
  subject: string;
  htmlBody: string;
  plainBody?: string;
  attemptCount: number;
};

export type ClaimedPendingEmail = PendingEmail & {
  sendClaimId: string;
};

export type EmailSendSuccessInput = {
  id: string;
  sendClaimId: string;
  sentAtNs: bigint;
};

export type EmailSendFailureInput = {
  id: string;
  sendClaimId: string;
  failedAtNs: bigint;
  nextAttemptAtNs: bigint;
  error: string;
};

export type HomeAssistantNotification =
  | {
      action: "notify";
      notificationId: string;
      title: string;
      message: string;
    }
  | {
      action: "dismiss";
      notificationId: string;
    };

export type ClaimedHomeAssistantOutboxItem = {
  id: string;
  sendClaimId: string;
  attemptCount: number;
  notification: HomeAssistantNotification;
};

export type HomeAssistantSendSuccessInput = {
  id: string;
  sendClaimId: string;
  sentAtNs: bigint;
};

export type HomeAssistantSendFailureInput = {
  id: string;
  sendClaimId: string;
  failedAtNs: bigint;
  nextAttemptAtNs: bigint;
  error: string;
};

export type HomeAssistantPort = {
  send: (notification: HomeAssistantNotification) => Promise<void>;
};

export type OpenAlertCounts = Pick<Summary, "open" | "critical" | "warning">;

export type AlertLedgerRepository = {
  ingestWebhook: (input: IngestWebhookInput) => Promise<IngestWebhookResult>;
  reconcileSnapshot: (
    input: ReconcileSnapshotInput,
  ) => Promise<ReconcileSnapshotResult>;
  recordSnapshotFailure: (
    startedAtNs: bigint,
    completedAtNs: bigint,
    error: string,
  ) => Promise<void>;
  listAlerts: (input: AlertListInput) => Promise<AlertListResponse>;
  getAlert: (input: AlertDetailInput) => Promise<AlertDetail | null>;
  listEvents: (input: EventListInput) => Promise<EventListResponse>;
  summary: (input?: SummaryInput) => Promise<Summary>;
  openCounts: () => Promise<OpenAlertCounts>;
  checkDatabase: () => Promise<void>;
  systemStatus: (emailEnabled: boolean, nowNs: bigint) => Promise<SystemStatus>;
  pendingEmails: (
    nowNs: bigint,
    limit: number,
  ) => Promise<readonly PendingEmail[]>;
  claimPendingEmails: (
    nowNs: bigint,
    limit: number,
    sendingAtNs: bigint,
  ) => Promise<readonly ClaimedPendingEmail[]>;
  markEmailSent: (input: EmailSendSuccessInput) => Promise<void>;
  markEmailFailed: (input: EmailSendFailureInput) => Promise<void>;
  claimPendingHomeAssistantNotifications: (
    nowNs: bigint,
    limit: number,
    sendingAtNs: bigint,
  ) => Promise<readonly ClaimedHomeAssistantOutboxItem[]>;
  markHomeAssistantSent: (
    input: HomeAssistantSendSuccessInput,
  ) => Promise<void>;
  markHomeAssistantFailed: (
    input: HomeAssistantSendFailureInput,
  ) => Promise<void>;
  purgeExpiredRecords: (input: RetentionInput) => Promise<RetentionResult>;
  disconnect: () => Promise<void>;
};

export type AlertmanagerPort = {
  activeAlerts: () => Promise<readonly AlertmanagerSnapshotAlert[]>;
};

export type MailMessage = {
  messageId: string;
  subject: string;
  htmlBody: string;
  /** Plain-text alternative sent alongside the HTML body. */
  plainBody?: string;
  /** Mail tag; defaults to the alert-opening tag. */
  tag?: string;
};

export type MailPort = {
  send: (input: MailMessage) => Promise<void>;
};

export type PreviewPort = {
  previews: (input: PreviewInput, alert: AlertDetail) => Promise<Previews>;
  health: () => Promise<boolean>;
};

export type StoredOpsSnapshot = {
  id: string;
  generatedAtNs: bigint;
  receivedAtNs: bigint;
  snapshot: Snapshot;
};

export type StoredOpsFacet<K extends FacetKey = FacetKey> = {
  key: K;
  generatedAtNs: bigint;
  receivedAtNs: bigint;
  data: FacetByKey[K];
};

export type StoreOpsSnapshotInput = {
  snapshot: Snapshot;
  generatedAtNs: bigint;
  receivedAtNs: bigint;
  changes: readonly (ChangeEvent & { occurredAtNs: bigint })[];
  facets?: OpsFacets;
  retentionDays: number;
};

export type StoreOpsSnapshotResult = {
  snapshotId: string;
  changesUpserted: number;
  pruned: number;
};

export type ChangeQuery = {
  service?: string;
  sinceNs?: bigint;
  untilNs?: bigint;
  limit: number;
};

export type AlertChangeQuery = {
  /** Restrict to these alert namespaces; `undefined` means every alert. */
  namespaces?: readonly string[];
  sinceNs?: bigint;
  untilNs?: bigint;
  limit: number;
};

export type ViewerCursorRecord = {
  consumer: CursorConsumer;
  lastSeenAtNs: bigint;
  seenSignalIds: readonly string[];
};

export type IncidentWindowStats = {
  opened: number;
  /** Open-to-resolve durations of occurrences resolved inside the window. */
  resolveDurationsNs: readonly bigint[];
};

export type DigestRunKey = {
  kind: DigestKind;
  periodKey: string;
  messageId: string;
};

export type DigestClaim =
  | { outcome: "claimed" }
  | { outcome: "done"; status: "sent" | "skipped" }
  | { outcome: "busy" };

export type DigestArchiveFields = {
  severity?: DigestReport["status"]["severity"];
  summary?: string;
  needsMeCount?: number;
  attentionCount?: number;
  reportPayload?: DigestReport;
  htmlBody?: string;
  plainBody?: string;
};

export type CompletedDailyDigestSummary = {
  periodKey: string;
  status: "sent" | "skipped";
  severity: string | null;
  needsMeCount: number | null;
  attentionCount: number | null;
};

export type OpsRepository = {
  storeSnapshot: (
    input: StoreOpsSnapshotInput,
  ) => Promise<StoreOpsSnapshotResult>;
  latestSnapshot: () => Promise<StoredOpsSnapshot | null>;
  latestSnapshotReceivedAtNs: () => Promise<bigint | null>;
  /** The newest stored snapshot generated at or before `targetNs`. */
  snapshotAtOrBefore: (targetNs: bigint) => Promise<StoredOpsSnapshot | null>;
  getFacet: <K extends FacetKey>(key: K) => Promise<StoredOpsFacet<K> | null>;
  getAllFacets: () => Promise<{
    facets: OpsFacets;
    receivedAtNs: bigint | null;
    generatedAtNs: bigint | null;
  }>;
  listChanges: (query: ChangeQuery) => Promise<ChangeView[]>;
  countChanges: (input: {
    kind: ChangeEvent["kind"];
    sinceNs: bigint;
    untilNs: bigint;
  }) => Promise<number>;
  alertChanges: (query: AlertChangeQuery) => Promise<AlertLedgerChange[]>;
  incidentStats: (input: {
    sinceNs: bigint;
    untilNs: bigint;
  }) => Promise<IncidentWindowStats>;
  getCursor: (consumer: CursorConsumer) => Promise<ViewerCursorRecord | null>;
  putCursor: (record: ViewerCursorRecord) => Promise<void>;
  claimDigestRun: (
    key: DigestRunKey,
    nowNs: bigint,
    staleBeforeNs: bigint,
  ) => Promise<DigestClaim>;
  markDigestSent: (
    key: DigestRunKey,
    input: { sentAtNs: bigint; subject: string } & DigestArchiveFields,
  ) => Promise<void>;
  markDigestSkipped: (
    key: DigestRunKey,
    input: {
      skipReason: string;
      subject: string;
    } & Required<DigestArchiveFields>,
  ) => Promise<void>;
  markDigestFailed: (key: DigestRunKey, error: string) => Promise<void>;
  previousCompletedDailyDigest: (
    beforePeriodKey: string,
  ) => Promise<CompletedDailyDigestSummary | null>;
};

export type SeriesRangeRequest = {
  promql: string;
  startSeconds: number;
  endSeconds: number;
  stepSeconds: number;
};

export type SeriesPort = {
  range: (
    request: SeriesRangeRequest,
    signal?: AbortSignal,
  ) => Promise<
    readonly {
      metric: Readonly<Record<string, string>>;
      points: readonly [number, number][];
    }[]
  >;
  scalar: (promql: string) => Promise<number | null>;
};
