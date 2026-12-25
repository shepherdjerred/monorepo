import { expect, test } from "vitest";
import { formatReport } from "#commands/browser/reports.ts";

test("prints a failure report's cause, timeline, and screenshot", () => {
  const timestamp = "2026-12-22T19:55:58.000Z";
  const text = formatReport(
    {
      id: "rpt_1798228560000_0a1b2c3d",
      createdAt: "2026-12-22T19:56:00.000Z",
      host: "cluster-browser",
      scope: "temporal",
      profileName: null,
      agentId: null,
      sessionId: "ses_1",
      tabId: "tab_1",
      source: "caller",
      reason: "reddit-smps: human check",
      url: "https://www.reddit.com/",
      title: "",
      steps: [
        { timestamp, step: "read page", ok: true, count: 3 },
        { timestamp, step: "click e12", ok: false, count: 1 },
      ],
      browserErrors: [],
      failedRequests: [
        {
          timestamp,
          method: "GET",
          url: "https://www.reddit.com/a",
          status: null,
          error: "net::ERR_ABORTED",
        },
      ],
      screenshot: { status: "saved" },
    },
    "/tmp/shot.jpg",
  );
  expect(text).toMatchInlineSnapshot(`
    "reddit-smps: human check

    Report:     rpt_1798228560000_0a1b2c3d
    Time:       2026-12-22T19:56:00.000Z
    Page:       (no title)
    Address:    https://www.reddit.com/
    Browser:    cluster-browser · temporary profile · temporal
    Screenshot: /tmp/shot.jpg

    Steps
      19:55:58 ok     read page (x3)
      19:55:58 FAILED click e12

    Failed requests
      19:55:58 net::ERR_ABORTED GET https://www.reddit.com/a"
  `);
});
