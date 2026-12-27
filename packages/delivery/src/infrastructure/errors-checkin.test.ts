import { describe, expect, test } from "vitest";
import {
  checkReleaseErrorsCheckIn,
  ERRORS_CHECKIN_EXCEPTIONS,
  warnMissingErrorsCheckIn,
} from "./errors-checkin.ts";

describe("Delivery Errors check-in verification", () => {
  test("returns verified when Errors has a matching check-in", async () => {
    const result = await checkReleaseErrorsCheckIn({
      errorsApiUrl: "https://errors.tailnet-1a49.ts.net",
      component: "hub",
      release: "rel-42",
      environment: "production",
      fetchImpl: () =>
        Promise.resolve(
          Response.json({
            items: [
              {
                component: "hub",
                release: "rel-42",
                checkedInAt: "2026-12-26T20:00:00.000Z",
              },
            ],
          }),
        ),
    });
    expect(result).toEqual({
      status: "verified",
      checkedInAt: "2026-12-26T20:00:00.000Z",
    });
  });

  test("exempts errors itself and components on the shrinking exception list", async () => {
    const self = await checkReleaseErrorsCheckIn({
      errorsApiUrl: "https://errors.tailnet-1a49.ts.net",
      component: "errors",
      release: "rel-1",
    });
    expect(self.status).toBe("exempt");

    const listed = [...ERRORS_CHECKIN_EXCEPTIONS][0];
    expect(listed).toBeDefined();
    const exempt = await checkReleaseErrorsCheckIn({
      errorsApiUrl: "https://errors.tailnet-1a49.ts.net",
      component: listed ?? "tempo",
      release: "rel-1",
    });
    expect(exempt.status).toBe("exempt");
  });

  test("warns when a release has no Errors check-in", async () => {
    const warnings: string[] = [];
    const result = await warnMissingErrorsCheckIn(
      {
        errorsApiUrl: "https://errors.tailnet-1a49.ts.net",
        component: "hub",
        release: "rel-missing",
        fetchImpl: () => Promise.resolve(Response.json({ items: [] })),
      },
      (line) => warnings.push(line),
    );
    expect(result.status).toBe("warning");
    if (result.status === "warning") {
      expect(result.code).toBe("missing_checkin");
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("missing_checkin");
  });

  test("fails open with a warning when Errors is down or unreachable (never blocks)", async () => {
    const down = await checkReleaseErrorsCheckIn({
      errorsApiUrl: "https://errors.tailnet-1a49.ts.net",
      component: "hub",
      release: "rel-500",
      fetchImpl: () =>
        Promise.resolve(new Response("bad gateway", { status: 502 })),
    });
    expect(down.status).toBe("warning");
    if (down.status === "warning") {
      expect(down.code).toBe("errors_unreachable");
    }

    const unreachable = await checkReleaseErrorsCheckIn({
      errorsApiUrl: "https://errors.tailnet-1a49.ts.net",
      component: "hub",
      release: "rel-net",
      fetchImpl: () => Promise.reject(new Error("connect ECONNREFUSED")),
    });
    expect(unreachable.status).toBe("warning");
    if (unreachable.status === "warning") {
      expect(unreachable.code).toBe("errors_unreachable");
    }
  });
});
