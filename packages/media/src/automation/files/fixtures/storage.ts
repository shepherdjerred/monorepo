import type { Database } from "#infrastructure/database.ts";

/** Ensure the runtime mode is active for file-operation fixtures. */
export async function fixtureStorageAuthority(
  db: Database,
  _library: string,
  initialHandoff = false,
) {
  if (initialHandoff) return;
  await db.mediaRuntimeState.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", mode: "active", recoveryEpoch: 0 },
    update: { mode: "active" },
  });
}
