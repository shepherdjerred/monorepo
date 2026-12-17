import { z } from "zod/v4";

export const DiscordRequestLeaseSchema = z
  .object({
    schemaVersion: z.literal(2),
    holder: z.uuid().nullable(),
    leaseExpiresAt: z.iso.datetime({ offset: true }).nullable(),
    nextRequestAt: z.iso.datetime({ offset: true }),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.holder === null) !== (value.leaseExpiresAt === null)) {
      context.addIssue({
        code: "custom",
        message: "lease holder and expiry must both be set or both be null",
      });
    }
  });
export type DiscordRequestLease = z.infer<typeof DiscordRequestLeaseSchema>;

export type VersionedDiscordRequestLease = {
  etag: string;
  lease: DiscordRequestLease;
};

export type DiscordRateLimitStorage = {
  read: () => Promise<VersionedDiscordRequestLease | undefined>;
  compareAndSwap: (input: {
    expectedEtag: string | undefined;
    lease: DiscordRequestLease;
  }) => Promise<boolean>;
};

export type DiscordRateLimitCoordinator = {
  tryAcquire: (input: {
    holder: string;
    nowMs: number;
  }) => Promise<{ acquired: boolean; retryAfterMs: number }>;
  release: (input: {
    holder: string;
    completedAtMs: number;
    notBeforeMs?: number;
  }) => Promise<boolean>;
};

const DISCORD_REQUEST_INTERVAL_MS = 1000;
const DISCORD_IN_FLIGHT_LEASE_MS = 60_000;
const LEASE_CAS_RETRY_MS = 50;

/**
 * The Discord rate limit is enforced per application (bot token), not per
 * guild: two guilds read through the same application share one lease, while
 * guilds on different applications proceed independently. The lease object
 * lives in the shared `discord-archive` bucket.
 */
export function discordRateLimitLeaseKey(applicationId: string): string {
  if (!/^\d+$/.test(applicationId)) {
    throw new Error(`Discord application ID must be numeric: ${applicationId}`);
  }
  return `coordination/discord-rate-limit/${applicationId}.json`;
}

export function discordRequestLeaseDelayMs(
  nextRequestAt: string,
  nowMs: number,
): number {
  return Math.max(0, Date.parse(nextRequestAt) - nowMs);
}

export function discordRequestLeaseAvailabilityDelayMs(
  lease: DiscordRequestLease,
  nowMs: number,
): number {
  const requestDelay = discordRequestLeaseDelayMs(lease.nextRequestAt, nowMs);
  const holderDelay =
    lease.holder === null || lease.leaseExpiresAt === null
      ? 0
      : Math.max(0, Date.parse(lease.leaseExpiresAt) - nowMs);
  return Math.max(requestDelay, holderDelay);
}

export function createDiscordRateLimitCoordinatorWithStorage(
  storage: DiscordRateLimitStorage,
): DiscordRateLimitCoordinator {
  return {
    async tryAcquire(input) {
      const existing = await storage.read();
      if (existing !== undefined) {
        const retryAfterMs = discordRequestLeaseAvailabilityDelayMs(
          existing.lease,
          input.nowMs,
        );
        if (retryAfterMs > 0) {
          return { acquired: false, retryAfterMs };
        }
      }
      const acquired = await storage.compareAndSwap({
        expectedEtag: existing?.etag,
        lease: DiscordRequestLeaseSchema.parse({
          schemaVersion: 2,
          holder: input.holder,
          leaseExpiresAt: new Date(
            input.nowMs + DISCORD_IN_FLIGHT_LEASE_MS,
          ).toISOString(),
          nextRequestAt:
            existing?.lease.nextRequestAt ??
            new Date(input.nowMs).toISOString(),
        }),
      });
      return {
        acquired,
        retryAfterMs: acquired ? 0 : LEASE_CAS_RETRY_MS,
      };
    },
    async release(input) {
      for (;;) {
        const existing = await storage.read();
        if (existing?.lease.holder !== input.holder) {
          return false;
        }
        const nextRequestAtMs = Math.max(
          Date.parse(existing.lease.nextRequestAt),
          input.completedAtMs + DISCORD_REQUEST_INTERVAL_MS,
          input.notBeforeMs ?? 0,
        );
        const released = await storage.compareAndSwap({
          expectedEtag: existing.etag,
          lease: DiscordRequestLeaseSchema.parse({
            schemaVersion: 2,
            holder: null,
            leaseExpiresAt: null,
            nextRequestAt: new Date(nextRequestAtMs).toISOString(),
          }),
        });
        if (released) {
          return true;
        }
      }
    },
  };
}
