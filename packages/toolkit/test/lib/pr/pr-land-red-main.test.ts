import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { IncidentSummary } from "@shepherdjerred/incidents/contract";
import { landPr, type LandOptions } from "#commands/pr/land.ts";
import type {
  CheckRedMainAuthorization,
  WaitForMainIncident,
} from "#commands/pr/land-incidents.ts";
import type { waitForPr } from "#commands/ci.ts";
import { parseLandRequest } from "#handlers/pr.ts";
import { EXIT_CODES } from "#lib/ci/readiness.ts";
import type { WaitResult } from "#lib/ci/wait/wait.ts";
import { ciFixture, CI_HEAD } from "#test/lib/ci/fixtures.ts";
import {
  landTestObserver,
  NO_MERGE_QUOTA,
  readLandReceipts,
  readyWaitResult,
  stubPrForLand,
  TEST_MERGE_SHA,
} from "./pr-land-fixtures.ts";

const defaultOpts: LandOptions = { json: true, allowRedMain: false };

function incidentFixture(identifier = "INC-42"): IncidentSummary {
  return {
    id: "00000000-0000-4000-8000-000000000042",
    number: 42,
    identifier,
    kind: "incident",
    title: "Main CI is red",
    severity: "sev2",
    status: "investigating",
    systems: ["main-ci"],
    components: [],
    source: "main-ci",
    firingSignals: 0,
    declaredAt: "2026-12-05T00:00:00.000Z",
    resolvedAt: null,
    scheduledStart: null,
    scheduledEnd: null,
    updatedAt: "2026-12-05T00:05:00.000Z",
    revision: 1,
    url: `https://hub.sjer.red/incidents/${identifier}`,
    affectedCount: 2,
    command: {
      state: "owned",
      commander: {
        id: "00000000-0000-4000-8000-000000000001",
        key: "agent:commander",
        kind: "agent",
        name: "Commander",
        metadata: null,
        lastSeenAt: "2026-12-05T00:05:00.000Z",
      },
      dispatcher: null,
      leaseExpiresAt: null,
      takeoverEligibleAt: "2026-12-05T00:10:00.000Z",
    },
  };
}

function mainRedWaitResult(): WaitResult {
  const snapshot = ciFixture();
  return {
    snapshot: { ...snapshot, main: { ...snapshot.main, state: "red" } },
    verdict: {
      outcome: "main_red",
      reasons: ["The PR is ready, but main is red."],
      commands: ["toolkit ci main"],
    },
    elapsedMs: 1,
  };
}

function runLand(
  deps: Omit<Parameters<typeof landPr>[2], "quota">,
  opts: LandOptions = defaultOpts,
) {
  return landPr(
    {
      number: 99,
      observer: landTestObserver(),
      signal: new AbortController().signal,
    },
    opts,
    { ...deps, quota: NO_MERGE_QUOTA },
  );
}

function makeMergingSpy() {
  const merged = { value: false };
  stubPrForLand(merged);
  const merge = vi.fn(async () => {
    merged.value = true;
    return 0;
  });
  return { merge };
}

let stateDir = "";
beforeEach(async () => {
  stateDir = await mkdtemp(path.join(tmpdir(), "toolkit-red-main-"));
  vi.stubEnv("TOOLKIT_STATE_DIR", stateDir);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (stateDir !== "") {
    await rm(stateDir, { recursive: true, force: true });
    stateDir = "";
  }
});

describe("parseLandRequest red-main flags", () => {
  test("parses --incident, --force-allow-red-main, and --reason", () => {
    expect(
      parseLandRequest([
        "99",
        "--allow-red-main",
        "--incident",
        "INC-42",
        "--json",
      ]).options,
    ).toMatchObject({
      allowRedMain: true,
      incident: "INC-42",
      forceAllowRedMain: false,
      json: true,
    });

    expect(
      parseLandRequest([
        "99",
        "--force-allow-red-main",
        "--reason",
        "Hub outage during hotfix",
      ]).options,
    ).toMatchObject({
      allowRedMain: true,
      forceAllowRedMain: true,
      reason: "Hub outage during hotfix",
    });
  });

  test("rejects --force-allow-red-main without a non-empty --reason", () => {
    expect(() => parseLandRequest(["99", "--force-allow-red-main"])).toThrow(
      /--reason/u,
    );
    expect(() =>
      parseLandRequest(["99", "--force-allow-red-main", "--reason", "   "]),
    ).toThrow(/--reason/u);
  });
});

describe("pr land auto-join main-ci incident wait", () => {
  test("joins main-ci incident wait on main_red and merges automatically once resolved", async () => {
    const { merge } = makeMergingSpy();
    const errorSpy = vi.spyOn(console, "error").mockReturnValue();
    const wait = vi
      .fn<typeof waitForPr>()
      .mockResolvedValueOnce(mainRedWaitResult())
      .mockResolvedValueOnce(readyWaitResult("green"));
    const waitForMainIncident = vi.fn<WaitForMainIncident>(async () => ({
      outcome: "resolved",
      incident: incidentFixture(),
      dispatches: [],
    }));

    const { result, mergeCommitSha } = await runLand({
      wait,
      merge,
      waitForMainIncident,
    });

    expect(result.verdict.outcome).toBe("merged");
    expect(mergeCommitSha).toBe(TEST_MERGE_SHA);
    expect(waitForMainIncident).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledTimes(2);
    expect(wait.mock.calls[0]?.[2]).toMatchObject({ mainPolicy: "report" });
    expect(wait.mock.calls[1]?.[2]).toMatchObject({
      mainPolicy: "report",
      head: CI_HEAD,
    });
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("joining main-ci incident wait"),
    );
  });

  test("falls back to mainPolicy: 'require' on nothing-open or unreachable Hub Incidents", async () => {
    const errorSpy = vi.spyOn(console, "error").mockReturnValue();
    const scenarios: WaitForMainIncident[] = [
      async () => ({
        outcome: "nothing-open",
        system: "main-ci",
        dispatches: [],
      }),
      async () => {
        throw new Error("ECONNREFUSED hub.sjer.red");
      },
    ];

    for (const waitForMainIncident of scenarios) {
      const { merge } = makeMergingSpy();
      const wait = vi
        .fn<typeof waitForPr>()
        .mockResolvedValueOnce(mainRedWaitResult())
        .mockResolvedValueOnce(readyWaitResult("green"));
      const { result } = await runLand({ wait, merge, waitForMainIncident });
      expect(result.verdict.outcome).toBe("merged");
      expect(wait.mock.calls[1]?.[2]).toMatchObject({ mainPolicy: "require" });
    }
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Hub Incidents is unreachable"),
    );
  });

  test("returns main_red (exit 5) immediately when incident wait reports suspect or commander", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const merge = vi.fn();

    const suspect = await runLand({
      wait: async () => mainRedWaitResult(),
      merge,
      waitForMainIncident: async () => ({
        outcome: "suspect",
        incident: incidentFixture("INC-88"),
        dispatches: [],
      }),
    });
    expect(suspect.result.verdict.outcome).toBe("main_red");
    expect(EXIT_CODES[suspect.result.verdict.outcome]).toBe(5);
    expect(suspect.result.verdict.commands).toContain(
      "toolkit incident take INC-88",
    );

    const commander = await runLand({
      wait: async () => mainRedWaitResult(),
      merge,
      waitForMainIncident: async () => ({
        outcome: "commander",
        via: "already",
        incident: incidentFixture("INC-89"),
        dispatches: [],
      }),
    });
    expect(commander.result.verdict.outcome).toBe("main_red");
    expect(EXIT_CODES[commander.result.verdict.outcome]).toBe(5);
    expect(commander.result.verdict.commands).toContain(
      "toolkit pr land 99 --allow-red-main --incident INC-89",
    );
    expect(merge).not.toHaveBeenCalled();
  });

  test("returns timeout (exit 6) when incident wait times out or is canceled", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    for (const outcome of ["timeout", "canceled"] as const) {
      const merge = vi.fn();
      const { result } = await runLand({
        wait: async () => mainRedWaitResult(),
        merge,
        waitForMainIncident: async () => ({
          outcome,
          incident: incidentFixture(),
          dispatches: [],
        }),
      });
      expect(result.verdict.outcome).toBe("timeout");
      expect(EXIT_CODES[result.verdict.outcome]).toBe(6);
      expect(merge).not.toHaveBeenCalled();
    }
  });
});

describe("commander-gated --allow-red-main and --force-allow-red-main", () => {
  test("refuses --allow-red-main with exit 5 when caller is not active commander", async () => {
    stubPrForLand({ value: false });
    const merge = vi.fn();
    const checkRedMainAuthorization = vi.fn<CheckRedMainAuthorization>(
      async () => ({
        authorized: false,
        incidentId: "INC-42",
        detail: "Current session actor is not commander of INC-42.",
      }),
    );

    const { result, mergeCommitSha } = await runLand(
      {
        wait: async () => readyWaitResult("red"),
        merge,
        checkRedMainAuthorization,
      },
      { ...defaultOpts, allowRedMain: true, incident: "INC-42" },
    );

    expect(result.verdict.outcome).toBe("main_red");
    expect(EXIT_CODES[result.verdict.outcome]).toBe(5);
    expect(mergeCommitSha).toBeNull();
    expect(merge).not.toHaveBeenCalled();
    expect(checkRedMainAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ incidentRef: "INC-42" }),
    );
    expect(result.verdict.reasons.join("\n")).toContain(
      "active main-ci incident commandership",
    );
    expect(result.verdict.commands).toEqual([
      "toolkit incident check --system main-ci",
      "toolkit pr land 99",
    ]);
  });

  test("permits --allow-red-main for active commander and audits receipt", async () => {
    const { merge } = makeMergingSpy();
    const { result } = await runLand(
      {
        wait: async () => readyWaitResult("red"),
        merge,
        checkRedMainAuthorization: async () => ({
          authorized: true,
          incidentId: "INC-42",
        }),
      },
      { ...defaultOpts, allowRedMain: true },
    );

    expect(result.verdict.outcome).toBe("merged");
    expect(merge).toHaveBeenCalledTimes(1);
    const [receipt] = await readLandReceipts(stateDir);
    expect(receipt).toMatchObject({
      allowRedMain: true,
      forcedRedMain: false,
      incidentId: "INC-42",
      mainState: "red",
    });
  });

  test("permits --force-allow-red-main with --reason and treats --allow-red-main as no-op on green main", async () => {
    const checkRedMainAuthorization = vi.fn<CheckRedMainAuthorization>();
    const forced = makeMergingSpy();
    const forcedOutcome = await runLand(
      {
        wait: async () => readyWaitResult("red"),
        merge: forced.merge,
        checkRedMainAuthorization,
      },
      {
        ...defaultOpts,
        forceAllowRedMain: true,
        reason: "Emergency restore while Hub is offline",
      },
    );
    expect(forcedOutcome.result.verdict.outcome).toBe("merged");

    const green = makeMergingSpy();
    const greenOutcome = await runLand(
      {
        wait: async () => readyWaitResult("green"),
        merge: green.merge,
        checkRedMainAuthorization,
      },
      { ...defaultOpts, allowRedMain: true },
    );
    expect(greenOutcome.result.verdict.outcome).toBe("merged");
    expect(checkRedMainAuthorization).not.toHaveBeenCalled();

    const receipts = await readLandReceipts(stateDir);
    expect(receipts[0]).toMatchObject({
      allowRedMain: true,
      forcedRedMain: true,
      forceReason: "Emergency restore while Hub is offline",
      mainState: "red",
    });
    expect(receipts[1]).toMatchObject({
      allowRedMain: true,
      forcedRedMain: false,
      mainState: "green",
    });
  });
});
