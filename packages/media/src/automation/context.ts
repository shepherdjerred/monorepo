import type { Database } from "#infrastructure/database.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { PlexClient } from "#integrations/plex.ts";
import type { QbittorrentClient } from "#integrations/qbittorrent.ts";
import type { ProviderRegistry } from "./providers.ts";
import type { SearchPageCache } from "./provider-search/page-cache.ts";
import type { WorkflowStarter } from "./store.ts";
import type { TmdbClient } from "#integrations/tmdb.ts";
import type { WatchExecution } from "./plex-events/execution.ts";
import type {
  PlexAccess,
  PlexExecution,
} from "#shared/plex-events/contract.ts";
import type { LibraryManagementInvocation } from "#infrastructure/acquisition-identity/library-policy.ts";
import type {
  ReceiptQuery,
  ReceiptObservation,
} from "#integrations/notifications/receipts.ts";
import type { VariantDecisionClient } from "./variants/decisions.ts";

export type MediaAutomationContext = {
  db: Database;
  /** Policy time only; SDK, SQL and verification deadlines always use their original real clocks. */
  now?: () => Date;
  watchExecution: () => WatchExecution;
  plexAccess: (sectionType: "movie" | "show") => Promise<PlexAccess>;
  plexBindingExecution: () => PlexExecution;
  refreshRequesterAccess: (
    sponsors: readonly { userId: string; actorId: string }[],
    execution: PlexExecution,
  ) => Promise<void>;
  libraryManagement?: LibraryManagementInvocation;
  serverMachineId?: string;
  tmdb: TmdbClient;
  cipher: CredentialCipher;
  providers: ProviderRegistry;
  searchPages?: SearchPageCache;
  variantDecisions?: VariantDecisionClient | undefined;
  qbittorrent: QbittorrentClient;
  plex: PlexClient;
  userPlex: (serverToken: string) => PlexClient;
  startWorkflow: WorkflowStarter;
  describeWorkflow: (workflowId: string) => Promise<{
    status:
      | "RUNNING"
      | "COMPLETED"
      | "FAILED"
      | "CANCELLED"
      | "TERMINATED"
      | "CONTINUED_AS_NEW"
      | "TIMED_OUT"
      | "PAUSED"
      | "UNKNOWN"
      | "UNSPECIFIED";
    runId: string;
  } | null>;
  permittedSections: () => Promise<{ movie: string; series: string }>;
  gates: {
    acquisition: () => Promise<boolean>;
    sourceCleanup: () => Promise<boolean>;
    quarantine: () => Promise<boolean>;
    quarantineStatus?: () => Promise<boolean>;
    purge: () => Promise<boolean>;
    purgeStatus?: () => Promise<boolean>;
    capacityObservation?: () => Promise<boolean>;
  };
  publicOrigin: string;
  downloadRoot: string;
  notify: (message: {
    channel: "email" | "discord" | "discord_shared";
    recipient: string;
    subject: string;
    text: string;
    idempotencyKey: string;
  }) => Promise<{ receipt: string }>;
  reconcileNotification?: (input: ReceiptQuery) => Promise<ReceiptObservation>;
  personalDiscordAvailable?: () => Promise<boolean>;
  sharedAnnouncements?: () => Promise<{
    enabled: boolean;
    upgrades: boolean;
    channelId: string;
    available: boolean;
  }>;
};
