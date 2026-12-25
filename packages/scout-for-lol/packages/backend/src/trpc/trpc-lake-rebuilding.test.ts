import { expect, test } from "vitest";
import { ReportLakeRebuildingError } from "#src/report-lake/recovery/lake-recovery.ts";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";

await createOfflineTrpcHarness("trpc-lake-rebuilding-test");
const { publicProcedure, router } = await import("#src/trpc/trpc.ts");

test("a procedure that needs the lake says it is being rebuilt", async () => {
  const caller = router({
    preview: publicProcedure.query(() => {
      throw new Error("preview failed", {
        cause: new ReportLakeRebuildingError(),
      });
    }),
  }).createCaller({
    user: null,
    webSession: null,
    clientIp: null,
    requestId: "trpc-lake-rebuilding-test",
  });
  await expect(caller.preview()).rejects.toMatchObject({
    code: "SERVICE_UNAVAILABLE",
    message: expect.stringContaining("report data is being rebuilt"),
  });
});
