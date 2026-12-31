/**
 * The boundary between a person's Scout account and their Discord identity.
 *
 * `User.id` is the account key (`ScoutUserId`) and `DiscordIdentity` says which
 * Discord person it is. The two IDs are equal for everyone who first signed in
 * with Discord and different, or absent, for everyone else, so nothing outside
 * this module may derive one from the other.
 */
import {
  type DiscordAccountId,
  DiscordAccountIdSchema,
} from "@scout-for-lol/domain/identity/discord.ts";
import {
  type ScoutUserId,
  ScoutUserIdSchema,
} from "@scout-for-lol/domain/identity/brands.ts";
import type { User } from "#generated/prisma/client/index.js";
import type { Db, ExtendedPrismaClient } from "#src/database/index.ts";
import type { AccountUser, DiscordLinkedUser } from "#src/lib/account-user.ts";

type IdentityClient = Pick<Db, "user" | "discordIdentity">;

/** What a query on `User` must include for {@link toAccountUser}. */
export const withDiscordIdentity = {
  discordIdentity: { select: { discordUserId: true } },
} as const;

/** What a query must select from `User` for {@link discordIdOf}. */
export const accountIdentityFields = {
  id: true,
  ...withDiscordIdentity,
} as const;

type AccountIdentity = Pick<User, "id"> & {
  readonly discordIdentity: { readonly discordUserId: DiscordAccountId } | null;
};

/**
 * The Discord ID of a stored account.
 *
 * An account the previous release created after the `DiscordIdentity` backfill
 * has no identity row and a Discord ID for a key. An account that never had
 * Discord has a `u_` key, which is not a Discord ID, so it cannot be mistaken
 * for one.
 *
 * So deleting the identity row does not unlink someone whose key is a Discord
 * ID: they still read as that Discord person, and their next sign-in adds the
 * row back. A feature that unlinks Discord has to handle those accounts itself.
 */
export function discordIdOf(row: AccountIdentity): DiscordAccountId | null {
  if (row.discordIdentity !== null) return row.discordIdentity.discordUserId;
  const legacyKey = DiscordAccountIdSchema.safeParse(row.id);
  return legacyKey.success ? legacyKey.data : null;
}

export function toAccountUser(row: User & AccountIdentity): AccountUser {
  const { discordIdentity, ...account } = row;
  return {
    ...account,
    discordId: discordIdOf({ id: row.id, discordIdentity }),
  };
}

/** The same person with a Discord ID guaranteed, or null when they have none. */
export function asDiscordLinked(user: AccountUser): DiscordLinkedUser | null {
  const { discordId } = user;
  return discordId === null ? null : { ...user, discordId };
}

/** Both IDs of an account. One that no longer exists answers by its key. */
export async function accountIds(
  db: IdentityClient,
  userId: ScoutUserId,
): Promise<Pick<AccountUser, "id" | "discordId">> {
  const row = await db.user.findUnique({
    where: { id: userId },
    select: accountIdentityFields,
  });
  return {
    id: userId,
    discordId: discordIdOf(row ?? { id: userId, discordIdentity: null }),
  };
}

/** An account's Discord ID, or null when it has none or no longer exists. */
export async function discordIdOfAccount(
  db: IdentityClient,
  userId: ScoutUserId,
): Promise<DiscordAccountId | null> {
  const row = await db.user.findUnique({
    where: { id: userId },
    select: accountIdentityFields,
  });
  return row === null ? null : discordIdOf(row);
}

/**
 * The Discord ID of an account that reached a Discord-only path.
 *
 * Whoever admitted the work already required Discord, so an account without
 * one here is a broken invariant, not something to answer the person with.
 */
export async function requireDiscordIdOfAccount(
  db: IdentityClient,
  userId: ScoutUserId,
): Promise<DiscordAccountId> {
  const discordId = await discordIdOfAccount(db, userId);
  if (discordId === null) {
    throw new Error("This account has no Discord ID");
  }
  return discordId;
}

/**
 * The account of a Discord person, or null when they have never had one.
 *
 * Finds an account that is still missing its identity row by its key. When both
 * a linked account and such an account exist, the linked one is the person's.
 */
export async function findUserByDiscordId(
  db: IdentityClient,
  discordId: DiscordAccountId,
): Promise<DiscordLinkedUser | null> {
  const identity = await db.discordIdentity.findUnique({
    where: { discordUserId: discordId },
    select: { user: true },
  });
  const user =
    identity?.user ??
    (await db.user.findFirst({
      where: { id: newAccountKey(discordId), discordIdentity: { is: null } },
    }));
  return user === null ? null : { ...user, discordId };
}

/**
 * The account key of a Discord person who may not have an account yet: the one
 * they have, or the one {@link ensureDiscordUser} would give them.
 *
 * For work Discord starts that is billed to a person before anything has made
 * them an account, such as speech in a voice channel.
 */
export async function accountKeyOfDiscord(
  db: IdentityClient,
  discordId: DiscordAccountId,
): Promise<ScoutUserId> {
  const existing = await findUserByDiscordId(db, discordId);
  return existing?.id ?? newAccountKey(discordId);
}

/**
 * A new Discord person's account is keyed by their Discord ID, which is what
 * the previous release looks up and inserts by, so while both releases run
 * they agree on the row instead of each making one.
 */
function newAccountKey(discordId: DiscordAccountId): ScoutUserId {
  return ScoutUserIdSchema.parse(discordId);
}

/** The account key of each Discord person who has an account. */
export async function accountIdsByDiscordId(
  db: IdentityClient,
  discordIds: readonly DiscordAccountId[],
): Promise<ReadonlyMap<DiscordAccountId, ScoutUserId>> {
  if (discordIds.length === 0) return new Map<DiscordAccountId, ScoutUserId>();
  const [identities, unhealed] = await Promise.all([
    db.discordIdentity.findMany({
      where: { discordUserId: { in: [...discordIds] } },
      select: { discordUserId: true, userId: true },
    }),
    db.user.findMany({
      where: {
        id: { in: discordIds.map((discordId) => newAccountKey(discordId)) },
        discordIdentity: { is: null },
      },
      select: accountIdentityFields,
    }),
  ]);
  const accounts = new Map<DiscordAccountId, ScoutUserId>();
  for (const row of unhealed) {
    const discordId = discordIdOf(row);
    if (discordId !== null) accounts.set(discordId, row.id);
  }
  // Last, so a linked account wins over an unhealed one for the same person.
  for (const { discordUserId, userId } of identities) {
    accounts.set(discordUserId, userId);
  }
  return accounts;
}

/**
 * The server `Player` rows that are this person.
 *
 * `Player.discordId` is null for a player nobody linked, so filtering on a
 * missing Discord ID directly would match every one of them. This matches none.
 */
export function playersLinkedTo(discordId: DiscordAccountId | null) {
  return discordId === null ? { id: { in: [] } } : { discordId };
}

type DiscordProfile = Pick<User, "discordUsername"> &
  Partial<
    Pick<
      User,
      | "discordAvatar"
      | "discordAccessToken"
      | "discordRefreshToken"
      | "tokenExpiresAt"
    >
  >;

/**
 * The one way to get a Discord person's account, creating it if they have none.
 *
 * Every path that can meet someone for the first time through Discord goes
 * through here: web sign-in, dev login, `/scout ask`, `/dare` and voice. It
 * finds the account by identity, then by a legacy key, and adds the identity
 * when it is missing.
 *
 * Safe when several run at once, the previous release's own insert included:
 * each insert waits for a competing one and then leaves its row alone, and the
 * account and its identity are committed together.
 */
export async function ensureDiscordUser(
  db: Pick<ExtendedPrismaClient, "$transaction">,
  input: {
    readonly discordId: DiscordAccountId;
    /** Written when the account is new. */
    readonly create: DiscordProfile;
    /** Written over an existing account. */
    readonly update: Partial<DiscordProfile>;
    /** Development only: a key for a new account that is not its Discord ID. */
    readonly newAccountId?: ScoutUserId;
  },
): Promise<DiscordLinkedUser> {
  const { discordId } = input;
  return await db.$transaction(async (tx) => {
    const existing = await findUserByDiscordId(tx, discordId);
    const id = existing?.id ?? input.newAccountId ?? newAccountKey(discordId);
    let isNew = false;
    if (existing === null) {
      const inserted = await tx.user.createMany({
        data: [{ ...input.create, id }],
        skipDuplicates: true,
      });
      isNew = inserted.count === 1;
    }
    await tx.discordIdentity.createMany({
      data: [{ discordUserId: discordId, userId: id }],
      skipDuplicates: true,
    });
    const identity = await tx.discordIdentity.findUnique({
      where: { discordUserId: discordId },
      select: { userId: true },
    });
    if (identity?.userId !== id) {
      // Rolls back, so a second account for this person is never committed.
      throw new Error("This Discord person or account is linked elsewhere");
    }
    const user = await tx.user.update({
      where: { id },
      data: isNew ? {} : input.update,
    });
    return { ...user, discordId };
  });
}
