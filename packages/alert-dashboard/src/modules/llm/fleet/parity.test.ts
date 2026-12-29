import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import type { FleetHost } from "#modules/llm/reports/schema.ts";

import {
  caCell,
  commonVersion,
  fleetCounts,
  harnessCell,
  otherCallers,
  proxyCell,
  reportCell,
  versionCell,
  withExpectedHosts,
} from "./parity.ts";

const NOW = Temporal.Instant.from("2026-12-16T12:00:00Z");

function host(
  name: string,
  beat: Partial<NonNullable<FleetHost["heartbeat"]>> | null = {},
  callers: readonly string[] = [],
): FleetHost {
  return {
    host: name,
    heartbeat:
      beat === null
        ? null
        : {
            toolkit_version: "abc123",
            proxy_enabled: true,
            ca_not_after: "2027-12-16T12:00:00Z",
            installed_clis: ["claude"],
            last_seen_at: "2026-12-16T11:55:00Z",
            ...beat,
          },
    harnesses: callers.map((caller) => ({
      caller,
      provider: "anthropic",
      last_seen_at: "2026-12-16T10:00:00Z",
      request_count: 3,
    })),
  };
}

describe("fleet parity", () => {
  it("adds workstations that nothing was heard from", () => {
    const hosts = withExpectedHosts([host("zeta"), host("macbook")]);
    expect(hosts.map((entry) => entry.host)).toEqual([
      "desktop",
      "jobs",
      "karpathy",
      "macbook",
      "zeta",
    ]);
  });

  it("tells silent, absent and unknown harnesses apart", () => {
    expect(harnessCell(host("a", {}, ["claude"]), "claude").status).toBe("ok");
    expect(harnessCell(host("a"), "claude")).toMatchObject({
      status: "warning",
      label: "No traffic",
    });
    expect(harnessCell(host("a"), "codex").label).toBe("Not installed");
    expect(harnessCell(host("a", null), "codex").label).toBe("Unknown");
  });

  it("warns about old reports, a proxy that is off, and certificates", () => {
    const quiet = host("a", { last_seen_at: "2026-12-15T11:00:00Z" });
    expect(reportCell(quiet, NOW).status).toBe("warning");
    expect(reportCell(host("a", null), NOW).label).toBe("Never");
    expect(proxyCell(host("a", { proxy_enabled: false })).status).toBe("error");
    const until = (day: string) =>
      caCell(host("a", { ca_not_after: `${day}T12:00:00Z` }), NOW);
    expect(until("2026-12-24")).toEqual({
      status: "warning",
      label: "8 days left",
    });
    expect(until("2026-12-15")).toMatchObject({
      status: "error",
      label: "Expired",
    });
    expect(caCell(host("a", { ca_not_after: null }), NOW).label).toBe("None");
  });

  it("compares versions by how many hosts run them, not by size", () => {
    const hosts = [
      host("a", { toolkit_version: "aaa" }),
      host("b", { toolkit_version: "aaa" }),
      host("c", { toolkit_version: "zzz" }),
    ];
    expect(commonVersion(hosts)).toBe("aaa");
    expect(
      versionCell(host("c", { toolkit_version: "zzz" }), "aaa").status,
    ).toBe("warning");
    expect(commonVersion([host("d", null)])).toBeNull();
  });

  it("names callers that have no column", () => {
    expect(otherCallers(host("a", {}, ["claude", "renovate"]))).toEqual([
      "renovate",
    ]);
  });

  it("counts only hosts that ever reported where setup is concerned", () => {
    expect(
      fleetCounts(
        [host("a"), host("b", null), host("c", { proxy_enabled: false })],
        NOW,
      ),
    ).toEqual({
      hosts: 3,
      reporting: 2,
      heard: 2,
      proxied: 1,
      expiring: 0,
      outOfStep: 0,
    });
  });
});
