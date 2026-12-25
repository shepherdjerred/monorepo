import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FailureReport } from "#contract/report-schemas.ts";
import { ActionInputSchema } from "#contract/schemas.ts";
import {
  describeAction,
  refLabels,
  reportText,
  reportUrl,
} from "#core/report-redaction.ts";
import { ReportStore } from "#core/report-store.ts";

const LIMITS = { maxAgeMs: 60_000, maxReports: 3, maxBytes: 10_000 };

function report(atMs: number, suffix = "00000000"): FailureReport {
  return {
    id: `rpt_${String(atMs)}_${suffix}`,
    createdAt: new Date(atMs).toISOString(),
    host: "cluster-browser",
    scope: "temporal",
    profileName: null,
    agentId: null,
    sessionId: "ses_1",
    tabId: "tab_1",
    source: "caller",
    reason: "human check",
    url: "https://example.com/",
    title: "Example",
    steps: [],
    browserErrors: [],
    failedRequests: [],
    screenshot: { status: "saved" },
  };
}

const describeKind = (input: Record<string, unknown>) =>
  describeAction(
    ActionInputSchema.parse({ tabId: "tab_1", ...input }),
    refLabels([{ ref: "e12", role: "button", name: "Save" }]),
  );

describe("report redaction", () => {
  it("drops the parts of an address that can hold secrets", () => {
    expect(reportUrl("https://me:pw@example.com/reset?token=abc#code=1")).toBe(
      "https://example.com/reset",
    );
    expect(reportUrl("data:text/html,secret")).toBe("data:[omitted]");
    expect(reportUrl("not an address")).toBe("[invalid address]");
  });

  it("keeps only the first line of an error, with its addresses shortened", () => {
    expect(
      reportText(
        'Timeout loading https://example.com/a?code=9, retry\nCall log:\n  - fill("hunter2")',
      ),
    ).toBe("Timeout loading https://example.com/a retry");
  });

  it("names an action without the text it types", () => {
    expect(describeKind({ kind: "fill", ref: "e5", text: "hunter2" })).toBe(
      "fill e5",
    );
    expect(describeKind({ kind: "select", ref: "e5", value: "hunter2" })).toBe(
      "select e5",
    );
    expect(describeKind({ kind: "click", ref: "e12" })).toBe(
      'click button "Save" (e12)',
    );
    expect(describeKind({ kind: "press", key: "Enter" })).toBe("press Enter");
    expect(describeKind({ kind: "press", key: "h" })).toBe("press");
  });
});

describe("report store", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "browser-reports-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("removes the oldest reports past the count limit", async () => {
    const store = new ReportStore(directory, LIMITS);
    await store.init();
    const now = Date.now();
    await Promise.all(
      [5, 4, 3, 2, 1].map((age) =>
        store.save(report(now - age), Buffer.from("jpeg")),
      ),
    );
    const listed = await store.list();
    expect(listed.map((entry) => entry.id)).toEqual(
      [1, 2, 3].map((age) => report(now - age).id),
    );
    expect(await readdir(directory)).toHaveLength(3);
  });

  it("removes the oldest reports past the size limit", async () => {
    const store = new ReportStore(directory, LIMITS);
    await store.init();
    const now = Date.now();
    await store.save(report(now - 2), Buffer.alloc(6000));
    await store.save(report(now - 1), Buffer.alloc(6000));
    expect(await readdir(directory)).toEqual([report(now - 1).id]);
  });

  it("drops expired reports and interrupted saves when it starts", async () => {
    const store = new ReportStore(directory, LIMITS);
    await store.init();
    const old = new ReportStore(directory, { ...LIMITS, maxAgeMs: 1e9 });
    await old.save(report(Date.now() - 120_000), null);
    await Bun.write(
      path.join(directory, ".partial-rpt_1", "screenshot.jpg"),
      "half",
    );
    await store.init();
    expect(await readdir(directory)).toEqual([]);
  });

  it("refuses an ID that is not a report's", async () => {
    const store = new ReportStore(directory, LIMITS);
    await store.init();
    await expect(store.read("../profiles")).rejects.toThrow();
    expect(await store.read("rpt_1234567890123_00000000")).toBeNull();
  });
});
