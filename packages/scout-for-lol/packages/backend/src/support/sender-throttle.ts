import type { DiscordAccountId } from "@scout-for-lol/domain/identity/discord.ts";
import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import { TRPCError } from "@trpc/server";
import type { Db, ExtendedPrismaClient } from "#src/database/index.ts";

export const MAX_SUPPORT_UPLOADS_PER_MINUTE = 5;

export type SupportSenderThrottleState = {
  inboundAt: Date[];
  uploadAt: Date[];
  lastAlertAt: Date | null;
  lastReceiptAt: Date | null;
  lastFailureNoticeAt: Date | null;
};

export function reserveSupportUploads(
  state: SupportSenderThrottleState,
  count: number,
  now: Date,
): Date[] {
  const cutoff = new Date(now.getTime() - 60_000);
  const recent = state.uploadAt.filter((createdAt) => createdAt >= cutoff);
  if (count > 0 && recent.length + count > MAX_SUPPORT_UPLOADS_PER_MINUTE)
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Please wait a minute before sending more screenshots.",
    });
  return [...recent, ...Array.from({ length: count }, () => now)];
}

const EMPTY_THROTTLE: SupportSenderThrottleState = {
  inboundAt: [],
  uploadAt: [],
  lastAlertAt: null,
  lastReceiptAt: null,
  lastFailureNoticeAt: null,
};

/** Serializes external side effects for the same Scout requester. */
export async function lockScoutSupportSender(
  tx: Db,
  discordId: DiscordAccountId,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`support:${discordId}`}))`;
}

export async function lockSupportSender(
  tx: Db,
  discordId: DiscordAccountId,
): Promise<void> {
  await lockScoutSupportSender(tx, discordId);
  // Keep the gate locked across Discord sends and screenshot puts, including
  // work that already had a claim before the operator requested the freeze.
  await tx.$executeRaw`SELECT scout_require_legacy_support_writes_open()`;
}

/** A transaction keeps the legacy writer fenced until its central operation finishes. */
export async function scoutLegacySupportFrozen(db: Db) {
  const [gate] = await db.$queryRaw<{ frozen: boolean }[]>`
    SELECT "frozen" FROM "ScoutLegacySupportWriteGate" WHERE "id" = 1 FOR SHARE`;
  if (gate === undefined)
    throw new Error("Scout legacy Support fence is missing");
  return gate.frozen;
}

export async function readSupportSenderThrottle(
  tx: Db,
  discordId: DiscordAccountId,
): Promise<SupportSenderThrottleState> {
  const state = await tx.supportSenderThrottle.findUnique({
    where: { discordId: DiscordAccountIdSchema.parse(discordId) },
    select: {
      inboundAt: true,
      uploadAt: true,
      lastAlertAt: true,
      lastReceiptAt: true,
      lastFailureNoticeAt: true,
    },
  });
  return state ?? EMPTY_THROTTLE;
}

export async function writeSupportSenderThrottle(
  tx: Db,
  discordId: DiscordAccountId,
  state: SupportSenderThrottleState,
): Promise<void> {
  const id = DiscordAccountIdSchema.parse(discordId);
  await tx.supportSenderThrottle.upsert({
    where: { discordId: id },
    create: { discordId: id, ...state },
    update: state,
  });
}

export async function claimSupportFailureNotice(
  db: ExtendedPrismaClient,
  discordId: DiscordAccountId,
  now = new Date(),
): Promise<boolean> {
  return await db.$transaction(async (tx) => {
    await lockSupportSender(tx, discordId);
    const state = await readSupportSenderThrottle(tx, discordId);
    if (
      state.lastFailureNoticeAt !== null &&
      now.getTime() - state.lastFailureNoticeAt.getTime() < 60_000
    )
      return false;
    await writeSupportSenderThrottle(tx, discordId, {
      ...state,
      lastFailureNoticeAt: now,
    });
    return true;
  });
}
