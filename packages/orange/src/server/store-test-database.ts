import path from "node:path";
import { createMigratedTestDatabase } from "@shepherdjerred/test-postgres";
import { PrismaClient } from "#generated/prisma/client.ts";
import { createDatabaseAdapter } from "@shepherdjerred/orange/db.ts";
import { PrismaHnStore } from "./store-prisma.ts";

/** A store on a freshly migrated PostgreSQL database, dropped by `close`. */
export async function createStoreTestDatabase() {
  const database = await createMigratedTestDatabase({
    // test-postgres only drops databases with a prefix it knows.
    prefix: "tracker",
    packageRoot: path.resolve(import.meta.dir, "../.."),
    packageName: "orange",
  });
  const admin = new PrismaClient({
    adapter: createDatabaseAdapter(database.url),
  });
  const store = new PrismaHnStore(database.url);
  return {
    admin,
    store,
    close: async () => {
      await store.close();
      await admin.$disconnect();
      await database.drop();
    },
  };
}
