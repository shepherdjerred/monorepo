import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { z } from "zod";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";
import { dropTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId } from "#src/testing/test-ids.ts";
import { resetConfigurationForTests } from "#src/configuration.ts";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";

const objects = new Map<string, ArrayBuffer>();
const storage = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "PUT") {
      objects.set(pathname, await request.arrayBuffer());
      return new Response();
    }
    if (request.method === "DELETE") {
      objects.delete(pathname);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  },
});
const harness = await createOfflineTrpcHarness("scout-central-attachment-io");
const db = harness.prisma;
const user = testAccountId("100000000006010001");
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6QAAAABJRU5ErkJggg==",
  "base64",
);
const inboxFlag = "scout_support_central_intake_enabled";
const screenshotsFlag = "scout_support_conversations_enabled";

beforeAll(async () => {
  await initFeatureFlags({ environment: { FEATURE_FLAGS_MODE: "disabled" } });
});
beforeEach(() => {
  vi.stubEnv("ENVIRONMENT", "beta");
  vi.stubEnv("TEMPORAL_NAMESPACE", "beta");
  vi.stubEnv("SCOUT_RUNTIME_ROLE", "application");
  vi.stubEnv("SCOUT_SUPPORT_INTAKE_TOKEN", "fixture-intake-token".repeat(3));
  vi.stubEnv("SCOUT_SUPPORT_DELIVERY_TOKEN", "fixture-worker-token".repeat(3));
  vi.stubEnv("SUPPORT_BUCKET_NAME", "support-fixture");
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("AWS_ACCESS_KEY_ID", "fixture-key");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "fixture-secret");
  vi.stubEnv("AWS_ENDPOINT_URL_S3", storage.url.href);
  resetConfigurationForTests();
  addFlagOverride(inboxFlag, true, {});
  addFlagOverride(screenshotsFlag, true, {});
});
afterEach(async () => {
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(FALSE)`;
  resetFlagOverrides(inboxFlag);
  resetFlagOverrides(screenshotsFlag);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetConfigurationForTests();
  objects.clear();
});
afterAll(async () => {
  await storage.stop(true);
  await shutdownFeatureFlags();
  await dropTestDatabase(db, harness.dbPath);
});

type Receipt = Record<string, unknown>;
type FixtureCalls = Record<string, (input: Receipt) => unknown>;
const BatchSchema = z.object({ "0": z.record(z.string(), z.unknown()) });

function installPrivateSupportFixture(calls: FixtureCalls) {
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const req =
        input instanceof Request
          ? new Request(input, init)
          : new Request(input instanceof URL ? input.href : input, init);
      const target = new URL(req.url);
      if (target.hostname === "cdn.discordapp.com") return new Response(png);
      const operation = target.pathname.split(".").at(-1);
      if (operation === undefined)
        throw new Error("Expected a fixture procedure");
      const call = calls[operation];
      if (call === undefined)
        throw new Error(`Unexpected fixture procedure: ${operation}`);
      const payload =
        req.method === "POST"
          ? await req.json()
          : JSON.parse(target.searchParams.get("input") ?? "{}");
      const data = call(BatchSchema.parse(payload)["0"]);
      return Response.json([{ result: { data } }]);
    },
  );
}

test("uploads validated bytes with the freeze held and never creates a legacy attachment", async () => {
  const id = crypto.randomUUID();
  const objectKey = "support-central/synthetic-draft";
  const reserve = vi.fn(() => ({ id, objectKey, stored: false }));
  const complete = vi.fn(() => ({ id }));
  const remove = vi.fn(() => ({ removed: true, saved: false }));
  installPrivateSupportFixture({
    scoutIntakeStatus: () => ({ ready: true }),
    reserve,
    complete,
    remove,
  });
  const caller = harness.authedCaller(user);
  const input = {
    id,
    name: "synthetic.png",
    contentType: "image/png",
    base64: png.toString("base64"),
  } as const;
  await expect(caller.feedback.uploadScreenshot(input)).rejects.toMatchObject({
    code: "SERVICE_UNAVAILABLE",
  });
  expect(reserve).not.toHaveBeenCalled();
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
  await expect(
    caller.feedback.uploadScreenshot({ ...input, base64: "AAAA" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(reserve).not.toHaveBeenCalled();
  expect(await caller.feedback.uploadScreenshot(input)).toEqual({ id });
  const actor = { requesterId: `discord:${user}`, environment: "beta", id };
  expect(reserve).toHaveBeenCalledWith(expect.objectContaining(actor));
  expect(complete).toHaveBeenCalledWith({ ...actor, objectKey });
  expect(
    Buffer.from(
      objects.get(`/support-fixture/${objectKey}`) ?? new ArrayBuffer(0),
    ),
  ).toEqual(png);
  expect(await caller.feedback.removeScreenshot({ id })).toEqual({
    removed: true,
    saved: false,
  });
  expect(remove).toHaveBeenCalledWith(actor);
  expect(await db.supportAttachment.count()).toBe(0);
  expect(await db.supportJob.count()).toBe(0);
});

test("archives and deletes private bytes through leased jobs and skips a revoked lease", async () => {
  const { drainConfiguredScoutAttachments } =
    await import("#src/support/central-attachment-worker.ts");
  const objectKey = "support-central/synthetic-archive";
  const archive = {
    objectKey,
    kind: "archive",
    attemptId: crypto.randomUUID(),
    requesterId: `discord:${user}`,
  };
  const revoked = {
    ...archive,
    objectKey: "support-central/revoked",
    attemptId: crypto.randomUUID(),
  };
  const remove = { ...archive, kind: "delete", attemptId: crypto.randomUUID() };
  const jobs = [archive, revoked, remove];
  const settle = vi.fn(({ objectKey: key, outcome }: Receipt) => {
    const status = z.object({ status: z.string() }).parse(outcome).status;
    if (status === "stored")
      expect(objects.has(`/support-fixture/${String(key)}`)).toBe(true);
    if (status === "deleted")
      expect(objects.has(`/support-fixture/${String(key)}`)).toBe(false);
    return { settled: true };
  });
  installPrivateSupportFixture({
    claim: () => jobs.shift() ?? null,
    check: ({ kind, attemptId }) => {
      if (attemptId === revoked.attemptId) return null;
      if (kind === "delete") return { kind, objectKey };
      return {
        kind,
        objectKey,
        contentType: "image/png",
        exhausted: false,
        sourceUrl:
          "https://cdn.discordapp.com/attachments/100000000000000021/100000000000000024/screenshot.png",
      };
    },
    settle,
  });
  await db.$queryRaw`SELECT scout_set_legacy_support_write_freeze(TRUE)`;
  await drainConfiguredScoutAttachments(new AbortController().signal);
  expect(settle).toHaveBeenCalledTimes(2);
  expect(settle).toHaveBeenLastCalledWith(
    expect.objectContaining({ outcome: { status: "deleted" } }),
  );
  expect(objects.size).toBe(0);
  expect(await db.supportJob.count()).toBe(0);
});
