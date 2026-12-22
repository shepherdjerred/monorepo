import type { Database } from "#infrastructure/database.ts";

/** Exact scoped identity for disposable command fixtures; never a production bypass. */
export async function grantTestRequesterAccess(
  db: Database,
  userId: string,
  serverMachineId: string,
) {
  const user = await db.mediaUser.findUniqueOrThrow({ where: { id: userId } });
  const data = {
    serverMachineId,
    serverAccountId: user.plexAccountId,
    kind: "account",
    permittedSectionIds: ["1", "2"],
    permittedMediaKinds: ["movie", "series"],
    plexRestricted: false,
    verifiedAt: new Date(),
  };
  await db.plexIdentityMapping.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}
