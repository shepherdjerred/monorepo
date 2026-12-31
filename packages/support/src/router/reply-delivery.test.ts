import { afterAll, afterEach, expect, test, vi } from "vitest";
import { PrismaClient } from "#prisma/client.ts";
import { scoutDeliveryScope } from "#src/access.ts";
import { createDatabaseAdapter } from "#src/db.ts";
import { appRouter } from "#src/router.ts";
import { SupportStore } from "#src/store/index.ts";

const db = new PrismaClient({
  adapter: createDatabaseAdapter("postgresql://localhost/support_unused"),
});
const store = new SupportStore(db);
const worker = appRouter.createCaller({
  identity: {
    kind: "machine",
    id: "scout-mute-fixture",
    scopes: [scoutDeliveryScope("prod")],
  },
  requestId: "scout-mute-fixture",
  request: new Request("http://localhost/trpc"),
  store,
  repliesEnabled: async () => true,
  codeDraftsEnabled: async () => false,
  missingScoutCredentials: () => [],
});

afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await db.$disconnect();
});

test.each([
  ["ready", true],
  ["muted", false],
  ["stale", false],
] as const)(
  "returns a compatible boolean and an opt-in %s decision",
  async (permission, allowed) => {
    vi.spyOn(store, "checkDelivery").mockResolvedValue(permission);
    const attempt = {
      product: "scout",
      environment: "prod",
      channel: "scout-discord",
      id: crypto.randomUUID(),
      attemptId: crypto.randomUUID(),
    } as const;

    await expect(worker.adapters.checkDelivery(attempt)).resolves.toBe(allowed);
    await expect(
      worker.adapters.checkDelivery({ ...attempt, includeMute: true }),
    ).resolves.toBe(permission);
  },
);
