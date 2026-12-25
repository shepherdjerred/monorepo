import { afterEach, expect, it, vi } from "vitest";
import {
  nameFailureReport,
  reportBlockedRun,
  saveFailureReport,
} from "./failure-report.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const reporting = () => ({
  reportFailure: vi.fn((_reason: string) => Promise.resolve("rpt_1")),
});

it("names the report in a blocked result, and leaves a good one alone", async () => {
  const browser = reporting();
  const posted = { status: "verified", summary: "Posted" };
  await reportBlockedRun(browser, posted);
  expect(posted.summary).toBe("Posted");
  expect(browser.reportFailure).not.toHaveBeenCalled();

  const blocked = { status: "blocked", summary: "Refused" };
  await reportBlockedRun(browser, blocked);
  expect(blocked.summary).toBe("Refused [browser report rpt_1]");
});

it("names the report in an error, and keeps secrets out of the report", async () => {
  const browser = reporting();
  const error = new TypeError("Page changed after hunter2-secret");
  await nameFailureReport(browser, error, ["hunter2-secret"]);
  expect(error.message).toMatch(/ \[browser report rpt_1\]$/u);
  expect(browser.reportFailure).toHaveBeenCalledExactlyOnceWith(
    expect.not.stringContaining("hunter2-secret"),
  );
});

it("removes the worker's secrets from every report it sends", async () => {
  vi.stubEnv("ANTI_CAPTCHA_API_KEY", "solver-key-123456");
  const send = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(Response.json({ reportId: "rpt_1" })),
  );
  vi.stubGlobal("fetch", send);
  await expect(
    saveFailureReport(
      { baseUrl: "http://browser.test", token: "service-token-123456" },
      "tab_1",
      "pmc",
      "Refused service-token-123456 and solver-key-123456",
    ),
  ).resolves.toBe("rpt_1");
  expect(send.mock.calls[0]?.[1].body).toBe(
    JSON.stringify({ reason: "pmc: Refused *** and ***" }),
  );
});
