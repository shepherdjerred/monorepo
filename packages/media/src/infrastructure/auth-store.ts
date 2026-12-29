import type { AuthStore, MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import type { Database } from "./database.ts";
import type { PlexPermissionSnapshot } from "#application/plex-access.ts";
import type { Prisma } from "#generated/prisma/client.ts";

const ACCESS_WRITE_COOLDOWN_MS = 60_000;
const MAX_ACTIVE_PLEX_LOGINS = 100;

function publicActor(user: MediaActor): MediaActor {
  return {
    id: user.id,
    plexAccountId: user.plexAccountId,
    displayName: user.displayName,
    role: user.role,
    restricted: user.restricted,
    canKeepPermanent: user.canKeepPermanent ?? false,
    version: user.version,
  };
}

export class PrismaAuthStore implements AuthStore {
  constructor(
    private readonly database: Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async prepareLoginSlot(now: Date): Promise<void> {
    await this.database.plexLogin.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    await this.database.mediaSession.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    const active = await this.database.plexLogin.count({
      where: { expiresAt: { gt: now } },
    });
    if (active >= MAX_ACTIVE_PLEX_LOGINS) {
      throw new MediaError(
        "too_many_logins",
        "Too many sign-ins in progress; try again shortly",
        429,
      );
    }
  }

  async saveLogin(input: Parameters<AuthStore["saveLogin"]>[0]): Promise<void> {
    await this.database.plexLogin.create({
      data: { ...input, pinId: String(input.pinId) },
    });
  }

  async getLogin(id: string) {
    const login = await this.database.plexLogin.findUnique({ where: { id } });
    if (!login) return null;
    const pinId = Number(login.pinId);
    if (!Number.isSafeInteger(pinId))
      throw new TypeError("Stored Plex PIN identifier is invalid");
    return { ...login, pinId };
  }

  completeLogin(input: Parameters<AuthStore["completeLogin"]>[0]) {
    return this.database.$transaction(async (db) => {
      const consumed = await db.plexLogin.deleteMany({
        where: { id: input.loginId, expiresAt: { gt: input.now } },
      });
      if (consumed.count !== 1)
        throw new MediaError(
          "login_consumed",
          "Login was already completed or expired",
          409,
        );
      const user = await db.mediaUser.upsert({
        where: { plexAccountId: input.accountId },
        create: {
          plexAccountId: input.accountId,
          displayName: input.displayName,
          role: input.accountId === input.ownerAccountId ? "owner" : "member",
        },
        update: {
          displayName: input.displayName,
          role: input.accountId === input.ownerAccountId ? "owner" : "member",
        },
      });
      await db.credential.upsert({
        where: { userId_kind: { userId: user.id, kind: "plex" } },
        create: {
          userId: user.id,
          kind: "plex",
          ciphertext: input.encryptedCredential,
        },
        update: { ciphertext: input.encryptedCredential },
      });
      const actor = await saveAccountAccess(
        db,
        user.id,
        input.access,
        input.now,
      );
      await db.mediaSession.create({
        data: {
          id: input.sessionId,
          userId: user.id,
          csrfHash: input.csrfHash,
          expiresAt: input.expiresAt,
        },
      });
      return actor;
    });
  }

  async getSession(id: string, now: Date) {
    const session = await this.database.mediaSession.findUnique({
      where: { id },
      include: {
        user: {
          include: {
            credentials: {
              where: { kind: "plex" },
              select: { ciphertext: true },
              take: 1,
            },
          },
        },
      },
    });
    if (!session || session.expiresAt <= now) return null;
    const [credential] = session.user.credentials;
    if (credential === undefined)
      throw new Error("Stored Plex credential is missing for active session");
    return {
      actor: publicActor(session.user),
      csrfHash: session.csrfHash,
      encryptedCredential: credential.ciphertext,
      expiresAt: session.expiresAt,
    };
  }

  async updateCredential(
    userId: string,
    ciphertext: string,
    expectedCiphertext: string,
  ): Promise<boolean> {
    const result = await this.database.credential.updateMany({
      where: { userId, kind: "plex", ciphertext: expectedCiphertext },
      data: { ciphertext },
    });
    return result.count === 1;
  }

  async revokeSession(id: string): Promise<void> {
    await this.database.mediaSession.deleteMany({ where: { id } });
  }

  async updateAccess(
    userId: string,
    access: PlexPermissionSnapshot,
  ): Promise<MediaActor> {
    const user = await this.database.mediaUser.findUniqueOrThrow({
      where: { id: userId },
      include: { plexIdentity: true },
    });
    assertAccountAccessIdentity(user, user.plexIdentity, access);
    const prior = user.plexIdentity;
    if (
      prior !== null &&
      prior.verifiedAt !== null &&
      !isScopeChanged(prior, access) &&
      this.now().getTime() - prior.verifiedAt.getTime() <
        ACCESS_WRITE_COOLDOWN_MS
    ) {
      return publicActor(user);
    }
    return this.database.$transaction((db) =>
      saveAccountAccess(db, userId, access, this.now()),
    );
  }
}

function assertAccountAccessIdentity(
  user: Pick<MediaActor, "plexAccountId">,
  prior: { kind: string } | null,
  access: PlexPermissionSnapshot,
): void {
  if (user.plexAccountId !== access.accountId)
    throw new MediaError(
      "plex_identity_changed",
      "Plex account identity changed",
      403,
    );
  if (prior?.kind === "managed")
    throw new MediaError(
      "managed_profile_login",
      "Managed profiles cannot independently sign in",
      403,
    );
}

function isScopeChanged(
  prior: {
    serverMachineId: string;
    plexRestricted: boolean;
    permittedSectionIds: readonly string[];
    permittedMediaKinds: readonly string[];
  } | null,
  access: PlexPermissionSnapshot,
): boolean {
  return (
    prior?.serverMachineId !== access.serverMachineId ||
    prior.plexRestricted !== access.plexRestricted ||
    JSON.stringify([...prior.permittedSectionIds].sort()) !==
      JSON.stringify([...access.permittedSectionIds].sort()) ||
    JSON.stringify([...prior.permittedMediaKinds].sort()) !==
      JSON.stringify([...access.permittedMediaKinds].sort())
  );
}

async function saveAccountAccess(
  db: Prisma.TransactionClient,
  userId: string,
  access: PlexPermissionSnapshot,
  now: Date,
): Promise<MediaActor> {
  await db.$queryRaw`SELECT id FROM "MediaUser" WHERE id = ${userId} FOR UPDATE`;
  const user = await db.mediaUser.findUniqueOrThrow({ where: { id: userId } });
  const prior = await db.plexIdentityMapping.findUnique({ where: { userId } });
  assertAccountAccessIdentity(user, prior, access);
  const scope = {
    serverMachineId: access.serverMachineId,
    permittedSectionIds: access.permittedSectionIds,
    permittedMediaKinds: access.permittedMediaKinds,
    plexRestricted: access.plexRestricted,
    verifiedAt: now,
  };
  const scopeChanged = isScopeChanged(prior, access);
  await db.plexIdentityMapping.upsert({
    where: { userId },
    create: { userId, kind: "account", ...scope },
    update: {
      ...scope,
      ...(scopeChanged ? { version: { increment: 1 } } : {}),
      ...(prior?.serverMachineId === access.serverMachineId
        ? {}
        : { serverAccountId: null, homeUserId: null }),
    },
  });
  // A changed existing scope must reach /me on this same request. Serialize on
  // the account so concurrent refreshes advance its cache boundary only once.
  const current =
    prior !== null && scopeChanged
      ? await db.mediaUser.update({
          where: { id: userId },
          data: { version: { increment: 1 } },
        })
      : user;
  return publicActor(current);
}
