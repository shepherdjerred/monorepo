import type {
  AdminOverviewResponse,
  AdminRetryResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import type { MailSettings } from "./config.ts";
import type { MailRepository } from "./store-types.ts";
import type { ListMessagesFilter } from "./store-queries.ts";

export type TlsExpirySnapshot = {
  readonly iso: string;
  readonly epochSeconds: number;
};

/** What the admin REST routes and the admin tRPC procedures both read. */
export type AdminDependencies = {
  readonly store: MailRepository;
  readonly upstreamHost: string;
  readonly upstreamPort: number;
  readonly smtpListenerPort: number | null;
  readonly isSmtpReady?: () => boolean;
  readonly getSmtpTlsCertExpiry?: () => Promise<TlsExpirySnapshot | null>;
  readonly isRelayEnabled: () => Promise<boolean>;
  readonly getSettings: () => Promise<MailSettings>;
  readonly configuredClientIds?: readonly string[];
  readonly onMessageQueued: () => void;
  readonly now?: () => Date;
};

/** The outbox counts, relay state and per-caller stats the console opens on. */
export async function readAdminOverview(
  deps: AdminDependencies,
): Promise<AdminOverviewResponse> {
  const [enabled, settings, tlsExpiry] = await Promise.all([
    deps.isRelayEnabled(),
    deps.getSettings(),
    deps.getSmtpTlsCertExpiry === undefined
      ? Promise.resolve(null)
      : deps.getSmtpTlsCertExpiry(),
  ]);
  return await deps.store.getOverview(
    {
      enabled,
      upstreamHost: deps.upstreamHost,
      upstreamPort: deps.upstreamPort,
      smtpListenerPort: deps.smtpListenerPort,
      smtpTlsCertExpiresAt: tlsExpiry?.iso ?? null,
      retentionDays: settings.retentionDays,
    },
    deps.configuredClientIds ?? [],
    (deps.now ?? (() => new Date()))().toISOString(),
  );
}

type OptionalFilter = {
  readonly [K in keyof ListMessagesFilter]?: ListMessagesFilter[K] | undefined;
};

/** Drops the filter keys that are absent, as the store expects. */
export function listFilter(query: OptionalFilter): ListMessagesFilter {
  return {
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.clientId === undefined ? {} : { clientId: query.clientId }),
    ...(query.tag === undefined ? {} : { tag: query.tag }),
    ...(query.q === undefined ? {} : { q: query.q }),
    ...(query.limit === undefined ? {} : { limit: query.limit }),
    ...(query.offset === undefined ? {} : { offset: query.offset }),
  };
}

export type RetryOutcome =
  | { readonly kind: "ok"; readonly response: AdminRetryResponse }
  | { readonly kind: "not_found"; readonly error: string }
  | { readonly kind: "conflict"; readonly error: string };

/** Re-queues a failed or retrying message and wakes the relay. */
export async function retryAdminMessage(
  deps: AdminDependencies,
  id: string,
): Promise<RetryOutcome> {
  const retried = await deps.store.retryMessage(
    id,
    (deps.now ?? (() => new Date()))().toISOString(),
  );
  if (retried.kind === "not_found") {
    return { kind: "not_found", error: "Message not found" };
  }
  if (retried.kind === "invalid_status") {
    return {
      kind: "conflict",
      error: `Cannot retry message in '${retried.status}' status`,
    };
  }
  deps.onMessageQueued();
  return { kind: "ok", response: { message: retried.message } };
}
