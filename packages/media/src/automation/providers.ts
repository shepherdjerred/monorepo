import { z } from "zod";
import {
  ProviderReferenceSchema,
  ProviderEditionEvidenceSchema,
} from "#shared/acquisition/catalog.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  KnabenProvider,
  PirateBayProvider,
  AvistazFamilyProvider,
  type ProviderCandidate,
  type ProviderSearch,
  type ProviderSearchPage,
  type ProviderRecentPage,
} from "#integrations/providers.ts";
import { MagnetDownloadProvider } from "#integrations/magnetdownload.ts";
import { resumeMagnetDownloadSearch } from "./provider-search/magnetdownload.ts";
import { IntegrationError, type FetchTransport } from "#integrations/http.ts";
import { setTimeout } from "node:timers/promises";
import {
  ProviderConfigurationSchema,
  defaultProviderConfiguration,
} from "#shared/admin.ts";

export const ProviderIdSchema = z.enum([
  "knaben",
  "thepiratebay",
  "magnetdownload",
  "privatehd",
  "avistaz",
  "animez",
]);
export const StoredCandidateSchema = z.object({
  availabilityObservedAtV1: z.iso.datetime().optional(),
  references: z.array(ProviderReferenceSchema).max(20).optional(),
  editionEvidence: z.array(ProviderEditionEvidenceSchema).max(20).optional(),
  providerId: ProviderIdSchema,
  providerReleaseId: z.string(),
  title: z.string(),
  sizeBytes: z.number(),
  seeders: z.number().nullable(),
  infoHash: z.string(),
  detailsUrl: z.string(),
  download: z.object({
    kind: z.enum(["magnet", "torrent"]),
    value: z.string(),
  }),
});
export type TrackerClient = {
  search: (input: ProviderSearch) => Promise<ProviderCandidate[]>;
  searchPage?: (input: ProviderSearch) => Promise<ProviderSearchPage>;
  recent?: (input: { page: number }) => Promise<ProviderRecentPage>;
  download?: (candidate: ProviderCandidate) => Promise<Uint8Array<ArrayBuffer>>;
};
export type ProviderRegistry = {
  withProvider: <T>(
    providerId: string,
    work: (client: TrackerClient) => Promise<T>,
    options?: { deferLocalPacing: true },
  ) => Promise<T>;
};

/** Only local admission can promise a safe recheck; remote failures keep their own semantics. */
export class ProviderAdmissionDeferred extends IntegrationError {
  constructor(
    service: string,
    readonly retryAt: Date,
    readonly admission: "lease_busy" | "cooldown" | "session_expired",
  ) {
    super(
      service,
      "rate-limited",
      429,
      Math.max(1, Math.ceil((retryAt.getTime() - Date.now()) / 1000)),
    );
  }
}

export class DatabaseProviderRegistry implements ProviderRegistry {
  private readonly sessions = new Map<
    string,
    { credentialFingerprint: string; token: string; accepted: boolean }
  >();

  constructor(
    private readonly db: Database,
    private readonly cipher: CredentialCipher,
    private readonly fetchTransport: FetchTransport = fetch,
  ) {}

  private async client(
    providerId: string,
    transport: FetchTransport,
    authTransport: FetchTransport,
    ownerId: string,
  ): Promise<TrackerClient> {
    const id = ProviderIdSchema.parse(providerId);
    if (id === "knaben") return new KnabenProvider(transport);
    if (id === "thepiratebay") return new PirateBayProvider(transport);
    if (id === "magnetdownload") {
      const client = new MagnetDownloadProvider(transport);
      return {
        search: (input) =>
          resumeMagnetDownloadSearch(
            { db: this.db, cipher: this.cipher, ownerId },
            client,
            input,
          ),
      };
    }
    const provider = await this.db.mediaProvider.findUniqueOrThrow({
      where: { id },
    });
    if (provider.credentialId === null)
      throw new IntegrationError(id, "authentication");
    const credential = await this.db.credential.findUniqueOrThrow({
      where: { id: provider.credentialId },
    });
    const credentialFingerprint = this.cipher.fingerprint(
      JSON.stringify([credential.id, credential.ciphertext]),
      `provider-session:${id}`,
    );
    const session = this.sessions.get(id);
    const token =
      session?.credentialFingerprint === credentialFingerprint
        ? session.token
        : undefined;
    if (token === undefined) this.sessions.delete(id);
    const authentication = z
      .object({ username: z.string(), password: z.string(), pid: z.string() })
      .parse(
        JSON.parse(
          this.cipher.decrypt(credential.ciphertext, `provider:${id}`),
        ),
      );
    let sessionToken = token;
    if (sessionToken === undefined) {
      sessionToken = await new AvistazFamilyProvider(
        { providerId: id, ...authentication },
        authTransport,
      ).login();
      this.sessions.set(id, {
        credentialFingerprint,
        token: sessionToken,
        accepted: false,
      });
    }
    return new AvistazFamilyProvider(
      { providerId: id, ...authentication },
      transport,
      sessionToken,
    );
  }

  async withProvider<T>(
    providerId: string,
    work: (client: TrackerClient) => Promise<T>,
    options?: { deferLocalPacing: true },
  ): Promise<T> {
    const configuration = await this.db.mediaProvider.findUniqueOrThrow({
      where: { id: providerId },
    });
    if (!configuration.enabled)
      throw new IntegrationError(providerId, "interaction-required");
    const policy = ProviderConfigurationSchema.parse({
      ...defaultProviderConfiguration,
      ...z.record(z.string(), z.unknown()).parse(configuration.configuration),
    });
    const ownerId = crypto.randomUUID();
    const now = new Date();
    await this.db.providerLease.upsert({
      where: { providerId },
      create: { providerId, nextAllowedAt: now },
      update: {},
    });
    const leased = await this.db.providerLease.updateMany({
      where: {
        providerId,
        nextAllowedAt: { lte: now },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      data: { ownerId, leaseUntil: new Date(now.getTime() + 300_000) },
    });
    if (leased.count !== 1) {
      const current = await this.db.providerLease.findUniqueOrThrow({
        where: { providerId },
      });
      const observedAt = Date.now();
      const busy =
        current.leaseUntil !== null &&
        current.leaseUntil.getTime() > observedAt;
      // A live owner may release early. Recheck at normal pacing or its expiry;
      // the next claim must still prove both lease availability and cooldown.
      const recheckAt =
        busy && current.leaseUntil !== null
          ? Math.min(
              current.leaseUntil.getTime(),
              observedAt + policy.minimumIntervalSeconds * 1000,
            )
          : observedAt + 1000;
      throw new ProviderAdmissionDeferred(
        providerId,
        new Date(Math.max(recheckAt, current.nextAllowedAt.getTime())),
        busy ? "lease_busy" : "cooldown",
      );
    }
    let backoffSeconds = policy.minimumIntervalSeconds;
    let localRetryAt: Date | undefined;
    try {
      const deferLocalPacing = options?.deferLocalPacing === true;
      const transportConfig = {
        providerId,
        ownerId,
        intervalSeconds: policy.minimumIntervalSeconds,
        deferLocalPacing,
      };
      const result = await work(
        await this.client(
          providerId,
          this.transport(transportConfig),
          this.transport({ ...transportConfig, advanceCooldown: false }),
          ownerId,
        ),
      );
      this.acceptSession(providerId);
      await this.db.mediaProvider.update({
        where: { id: providerId },
        data: { lastError: null },
      });
      return result;
    } catch (error) {
      if (error instanceof ProviderAdmissionDeferred) {
        localRetryAt = error.retryAt;
      } else if (error instanceof IntegrationError) {
        if (this.sessionExpired(providerId, error)) {
          localRetryAt = new Date(
            Date.now() + policy.minimumIntervalSeconds * 1000,
          );
          throw new ProviderAdmissionDeferred(
            providerId,
            localRetryAt,
            "session_expired",
          );
        }
        backoffSeconds = Math.max(
          backoffSeconds,
          error.retryAfterSeconds ?? 60,
        );
        await this.db.mediaProvider.update({
          where: { id: providerId },
          data: { lastError: error.kind },
        });
      }
      throw error;
    } finally {
      await this.db.providerLease.updateMany({
        where: { providerId, ownerId },
        data: {
          ownerId: null,
          leaseUntil: null,
          nextAllowedAt:
            localRetryAt ?? new Date(Date.now() + backoffSeconds * 1000),
        },
      });
    }
  }

  private acceptSession(providerId: string): void {
    const session = this.sessions.get(providerId);
    if (session !== undefined) session.accepted = true;
  }

  /**
   * Trackers end sessions without notice. Refusing a token they accepted before
   * means it expired, so the caller retries with a new sign-in. A token they
   * never accepted is a real failure, which also stops repeated sign-ins.
   * 403 refuses the action rather than the token.
   */
  private sessionExpired(providerId: string, error: IntegrationError): boolean {
    if (error.kind !== "authentication") return false;
    const accepted = this.sessions.get(providerId)?.accepted === true;
    this.sessions.delete(providerId);
    return accepted && (error.status === 401 || error.status === 412);
  }

  private transport(config: {
    providerId: string;
    ownerId: string;
    intervalSeconds: number;
    deferLocalPacing: boolean;
    advanceCooldown?: boolean;
  }): FetchTransport {
    const {
      providerId,
      ownerId,
      intervalSeconds,
      deferLocalPacing,
      advanceCooldown = true,
    } = config;
    return async (url, init) => {
      const lease = await this.db.providerLease.findUniqueOrThrow({
        where: { providerId },
      });
      if (
        lease.ownerId !== ownerId ||
        lease.leaseUntil === null ||
        lease.leaseUntil.getTime() <= Date.now()
      )
        throw new IntegrationError(providerId, "conflict");
      const wait = Math.max(0, lease.nextAllowedAt.getTime() - Date.now());
      if (wait > 15_000) {
        if (deferLocalPacing)
          throw new ProviderAdmissionDeferred(
            providerId,
            lease.nextAllowedAt,
            "cooldown",
          );
        throw new IntegrationError(
          providerId,
          "rate-limited",
          429,
          Math.ceil(wait / 1000),
        );
      }
      if (wait > 0)
        await setTimeout(
          wait,
          undefined,
          init.signal === undefined || init.signal === null
            ? {}
            : { signal: init.signal },
        );
      if (advanceCooldown) {
        const changed = await this.db.providerLease.updateMany({
          where: { providerId, ownerId, leaseUntil: { gt: new Date() } },
          data: {
            nextAllowedAt: new Date(Date.now() + intervalSeconds * 1000),
          },
        });
        if (changed.count !== 1)
          throw new IntegrationError(providerId, "conflict");
      }
      return this.fetchTransport(url, init);
    };
  }
}
