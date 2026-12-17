import { describe, expect, test } from "vitest";
import type { ErrorsIssue } from "@shepherdjerred/ops-clients/errors.ts";
import type { PrometheusSample } from "@shepherdjerred/ops-clients/prometheus.ts";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { flagValueSchema } from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import {
  mapAi,
  monthProgress,
  monthToDateWindow,
  type AiSamples,
} from "./ai.ts";
import { mapBugsink, unresolvedByProject } from "./bugsink.ts";
import { mapLogs } from "./logs.ts";
import {
  certificateSeverity,
  diskSeverity,
  mapMaintenance,
  type MaintenanceSamples,
} from "./maintenance.ts";
import { mapAnalytics, mapProbes } from "./product.ts";

const now = new Date("2026-09-24T12:00:00.000Z");
const context = { now, services: new ServiceIndex() };

function hoursAgo(hours: number): string {
  return new Date(now.getTime() - hours * 3_600_000).toISOString();
}

function sample(
  value: number,
  metric: Record<string, string> = {},
): PrometheusSample {
  return { metric, value };
}

function issue(id: string, overrides: Partial<ErrorsIssue>): ErrorsIssue {
  return {
    id,
    projectId: 1,
    firstSeen: hoursAgo(100),
    lastSeen: hoursAgo(1),
    events: 3,
    type: "TypeError",
    value: "boom",
    transaction: "GET /",
    muted: false,
    ...overrides,
  };
}

describe("bugsink", () => {
  test("new issues warn, old ones inform, muted and long-quiet ones are skipped", () => {
    const projects = [
      {
        project: { id: 1, name: "Streambot", slug: "streambot" },
        issues: [
          issue("new", { firstSeen: hoursAgo(2) }),
          issue("old", {}),
          issue("muted", { muted: true }),
          issue("quiet", { lastSeen: hoursAgo(24 * 30) }),
        ],
      },
    ];
    const result = mapBugsink(projects, context);
    expect(result.signals.map((s) => [s.id, s.severity, s.service])).toEqual([
      ["bugsink:issue:new", "warning", "streambot"],
      ["bugsink:issue:old", "info", "streambot"],
    ]);
    expect(result.signals[0]?.links?.[0]?.url).toBe(
      "https://errors.tailnet-1a49.ts.net/issues/new",
    );
    expect(result.metrics[0]?.value).toBe(3);
    expect(unresolvedByProject(projects).get("streambot")).toBe(3);
  });
});

describe("product", () => {
  test("down probes are errors mapped to a service", () => {
    const result = mapProbes(
      [
        sample(1, {
          job: "probe-tracker-internal",
          namespace: "tracker",
          service: "tracker",
          path: "internal",
        }),
        sample(0, {
          job: "probe-tracker-public",
          namespace: "tracker",
          service: "tracker",
          path: "public",
          instance: "x",
        }),
        sample(0, {
          job: "static-site-sjer.red",
          site: "sjer.red",
          endpoint: "root",
          instance: "https://sjer.red",
        }),
        // Live static-site probes carry namespace and path but no service.
        sample(0, {
          job: "probe-s3-static-sites-public",
          namespace: "s3-static-sites",
          path: "/app/",
        }),
      ],
      context,
    );
    expect(result.signals.map((s) => [s.title, s.service])).toEqual([
      ["tracker/tracker (public) is down", "tracker"],
      // Each site is its own service (X4); this catalog aliases no hostname.
      ["sjer.red is down", undefined],
      ["s3-static-sites (/app/) is down", "static-sites"],
    ]);
    expect(result.metrics[0]).toMatchObject({ value: 3, severity: "error" });
  });

  test("every catalogued site gets a traffic signal", () => {
    const result = mapAnalytics(
      [
        { siteKey: "scout-prod", host: "scout-for-lol.com", pageviews: 100 },
        { siteKey: "scout-prod", host: "www.scout-for-lol.com", pageviews: 5 },
      ],
      [{ host: "scout-for-lol.com", path: "/", pageviews: 80 }],
      context,
    );
    const scout = result.signals.find(
      (s) => s.id === "analytics:site:scout-prod",
    );
    expect(scout).toMatchObject({
      service: "scout-for-lol",
      title: "scout-prod: 105 pageviews (24h)",
      detail: "Top: / (80)",
      links: [
        {
          kind: "analytics",
          label: "Web analytics",
          url: "https://analytics.tailnet-1a49.ts.net/dashboards/website-metrics?siteKey=scout-prod",
        },
      ],
    });
    expect(
      result.signals.find((s) => s.id === "analytics:site:resume")?.title,
    ).toBe("resume: 0 pageviews (24h)");
    expect(result.metrics[0]?.value).toBe(105);
  });
});

function maintenance(
  overrides: Partial<MaintenanceSamples>,
): MaintenanceSamples {
  return {
    certificates: [],
    probeCertificates: [],
    filesystems: [],
    zpools: [],
    veleroBackups: [],
    cpu: [sample(0.25)],
    memory: [sample(0.5)],
    ...overrides,
  };
}

describe("maintenance", () => {
  test("threshold policies", () => {
    expect(certificateSeverity(20 * 86_400)).toBe("ok");
    expect(certificateSeverity(10 * 86_400)).toBe("warning");
    expect(certificateSeverity(3 * 86_400)).toBe("error");
    expect(diskSeverity(0.5)).toBe("ok");
    expect(diskSeverity(0.85)).toBe("warning");
    expect(diskSeverity(0.95)).toBe("error");
  });

  test("lists expiring certificates, full disks, and stale backups", () => {
    const result = mapMaintenance(
      maintenance({
        certificates: [
          sample(5 * 86_400, { namespace: "mail", name: "mail-smtp-tls" }),
        ],
        zpools: [sample(0.92, { zpool_name: "tank" })],
        filesystems: [
          sample(0.3, { instance: "torvalds", mountpoint: "/var" }),
          sample(0.82, { instance: "liskov", mountpoint: "/var/mnt/ci" }),
        ],
        veleroBackups: [sample(40 * 3600, { schedule: "nightly" })],
      }),
      [
        {
          name: "nightly",
          namespace: "velero",
          createdAt: hoursAgo(240),
          cronSchedule: "0 2 * * *",
          paused: false,
          maxAgeSeconds: 34 * 3600,
          alertForSeconds: 300,
          alertSeverity: "warning",
        },
      ],
      [],
      now,
    );
    expect(result.signals.map((s) => [s.id, s.severity])).toEqual([
      ["maintenance:certificate:mail/mail-smtp-tls", "error"],
      ["maintenance:filesystem:liskov:/var/mnt/ci", "warning"],
      ["maintenance:zpool:zpool tank", "error"],
      ["maintenance:backup:Velero nightly", "warning"],
    ]);
    expect(result.signals[1]).toMatchObject({
      kind: "filesystem",
      attributes: {
        instance: "liskov",
        mountpoint: "/var/mnt/ci",
        usedRatio: 0.82,
      },
    });
    expect(result.signals[2]?.attributes).toEqual({
      zpool: "tank",
      usedRatio: 0.92,
    });
    const metrics = Object.fromEntries(
      result.metrics.map((m) => [m.id, [m.value, m.section]]),
    );
    expect(metrics).toEqual({
      "maintenance.disk.max_used_ratio": [0.92, "maintenance"],
      "maintenance.certificates.expiring_soon": [1, "maintenance"],
      "maintenance.backups.stale": [1, "maintenance"],
      "maintenance.backups.failed": [null, "maintenance"],
      "cluster.cpu.used_ratio": [0.25, "platform"],
      "cluster.memory.used_ratio": [0.5, "platform"],
    });
  });

  test("a sample without its identifying label is a broken contract", () => {
    expect(() =>
      mapMaintenance(maintenance({ zpools: [sample(0.5)] }), [], [], now),
    ).toThrow(/zpool_name/);
  });
});

describe("logs", () => {
  test("lists the noisiest namespaces as info and totals every line", () => {
    const result = mapLogs(
      [
        { namespace: "tracker", lines: 12 },
        { namespace: "quiet", lines: 0 },
      ],
      context,
    );
    expect(result.signals.map((s) => [s.id, s.severity, s.service])).toEqual([
      ["logs:errors:tracker", "info", "tracker"],
    ]);
    expect(result.metrics[0]?.value).toBe(12);
  });
});

function ai(overrides: Partial<AiSamples>): AiSamples {
  return {
    clusterMtd: [],
    billedToday: [],
    macCostMtd: [],
    macTokens24h: [],
    clusterTokens24h: [],
    quotas: [],
    quotaResets: [],
    ...overrides,
  };
}

describe("ai", () => {
  test("month progress and window", () => {
    const { start, elapsed } = monthProgress(now);
    expect(start.toISOString()).toBe("2026-09-01T00:00:00.000Z");
    expect(elapsed).toBeCloseTo((23.5 * 24) / (30 * 24));
    expect(monthToDateWindow(now)).toBe(`${String(23.5 * 86_400)}s`);
    expect(monthToDateWindow(new Date("2026-10-01T00:00:10Z"))).toBe("60s");
  });

  test("projects catalog-priced usage without treating it as paid spend", () => {
    const spent = 100;
    const result = mapAi(
      ai({
        clusterMtd: [sample(spent)],
        macCostMtd: [sample(310.5, { source: "claude-code" })],
        macTokens24h: [sample(1000)],
        quotas: [
          sample(0.85, {
            provider: "anthropic",
            window_id: "5h",
            window_kind: "session",
          }),
        ],
        quotaResets: [
          sample(Date.parse("2026-09-24T15:00:00Z") / 1000, {
            provider: "anthropic",
            window_id: "5h",
          }),
        ],
      }),
      now,
    );
    const metrics = Object.fromEntries(
      result.metrics.map((m) => [m.id, [m.value, m.severity]]),
    );
    expect(metrics["ai.cost.month_to_date_usd"]).toEqual([spent, "ok"]);
    expect(metrics["ai.cost.projected_month_usd"]?.[1]).toBe("ok");
    expect(metrics["ai.cash.top_ups_month_to_date_usd"]).toEqual([
      null,
      "unknown",
    ]);
    expect(metrics["ai.tokens_24h"]).toEqual([1000, "ok"]);
    // 85% of a session window that resets in three hours clears by itself.
    expect(metrics["ai.quota.max_used_ratio"]).toEqual([0.85, "info"]);
    expect(result.signals[0]?.attributes).toEqual({
      provider: "anthropic",
      windowId: "5h",
      windowKind: "session",
      usedRatio: 0.85,
      resetsAt: "2026-09-24T15:00:00.000Z",
    });
    expect(result.signals.some((s) => s.id === "ai:budget")).toBe(false);
  });

  test("no token series at all is null, not zero", () => {
    const result = mapAi(ai({}), now);
    expect(
      result.metrics.find((m) => m.id === "ai.tokens_24h")?.value,
    ).toBeNull();
    expect(
      result.signals.every((signal) => signal.severity === "unknown"),
    ).toBe(true);
  });

  test("counts paid charges across providers in the UTC month", () => {
    const receipt = {
      provider: "openai" as const,
      transactionId: "r1",
      purchasedAt: "2026-09-01T00:00:00Z",
      amountCents: 2100,
    };
    const ledger = {
      receiptsReconciledAt: now.toISOString(),
      credits: {
        openai: {
          balanceCents: 0,
          verifiedAt: hoursAgo(1),
          renewsAt: "2026-10-12T00:00:00Z",
        },
        anthropic: {
          balanceCents: 4300,
          verifiedAt: hoursAgo(25),
          renewsAt: "2026-10-03T00:00:00Z",
        },
      },
      receipts: [
        receipt,
        { ...receipt, provider: "anthropic" as const },
        {
          ...receipt,
          provider: "other" as const,
          transactionId: "other-provider-charge-1",
          amountCents: 900,
        },
        {
          ...receipt,
          transactionId: "r2",
          purchasedAt: "2026-08-31T23:59:59Z",
        },
      ],
    };
    const parsedLedger = flagValueSchema("temporal-api-credit-ledger").parse(
      JSON.stringify(ledger),
    );
    const result = mapAi(
      ai({
        clusterMtd: [sample(1.5)],
        billedMtd: [
          sample(225, { provider: "anthropic", account: "default" }),
          sample(12.5, {
            provider: "openai",
            account: "Temporal / renovate-enrichment",
          }),
        ],
        billedFreshness: [
          sample(Date.parse(hoursAgo(0.25)) / 1000, { provider: "openai" }),
          sample(Date.parse(hoursAgo(3)) / 1000, { provider: "anthropic" }),
        ],
        projectCaps: [
          sample(30, {
            provider: "openai",
            account: "Temporal / renovate-enrichment",
          }),
        ],
        billed7d: [sample(72.5, { provider: "anthropic", account: "default" })],
      }),
      now,
      parsedLedger,
    );
    expect(
      result.metrics.find((m) => m.id === "ai.cash.top_ups_month_to_date_usd"),
    ).toMatchObject({ value: 51, severity: "error" });
    const signals = new Map(
      result.signals.map((signal) => [signal.id, signal]),
    );
    expect(signals.get("ai:api-credit:openai")).toMatchObject({
      severity: "warning",
      attributes: { balanceUsd: 0, exhausted: true },
    });
    expect(signals.get("ai:api-credit:anthropic")).toMatchObject({
      severity: "unknown",
      attributes: { stale: true },
    });
    expect(
      signals.get("ai:api-credit:anthropic")?.attributes,
    ).not.toHaveProperty("balanceUsd");
    expect(signals.get("ai:api-provider-spend:anthropic")).toMatchObject({
      severity: "unknown",
    });
    expect(
      signals.get("ai:api-project-spend:openai:Temporal / renovate-enrichment")
        ?.attributes,
    ).toEqual({
      provider: "openai",
      account: "Temporal / renovate-enrichment",
      monthToDateUsd: 12.5,
      capUsd: 30,
      remainingUsd: 17.5,
      capStatus: "api-managed",
    });
    expect(signals.get("ai:budget")).toMatchObject({
      severity: "error",
      needsMe: true,
    });
    expect(
      flagValueSchema("temporal-api-credit-ledger").safeParse(
        JSON.stringify({ ...ledger, receipts: [receipt, receipt] }),
      ).success,
    ).toBe(false);
    const afterRollover = mapAi(
      ai({}),
      new Date("2026-10-01T00:00:00Z"),
      parsedLedger,
    );
    expect(
      afterRollover.metrics.find(
        (m) => m.id === "ai.cash.top_ups_month_to_date_usd",
      )?.value,
    ).toBeNull();
  });
});

describe("ai credit debt and project caps", () => {
  test("an expired grant is stale even if verified recently; missing renewal dates are supported", () => {
    const ledger = flagValueSchema("temporal-api-credit-ledger").parse(
      JSON.stringify({
        receiptsReconciledAt: now.toISOString(),
        credits: {
          openai: {
            balanceCents: 2000,
            verifiedAt: hoursAgo(1),
            expiresAt: now.toISOString(),
          },
          anthropic: { balanceCents: 0, verifiedAt: hoursAgo(1) },
        },
        receipts: [],
      }),
    );
    const result = mapAi(ai({}), now, ledger);
    const signals = new Map(
      result.signals.map((signal) => [signal.id, signal]),
    );
    expect(signals.get("ai:api-credit:openai")).toMatchObject({
      severity: "unknown",
      attributes: { expiresAt: now.toISOString(), stale: true },
    });
    expect(signals.get("ai:api-credit:anthropic")).toMatchObject({
      severity: "warning",
      needsMe: true,
      title: "Anthropic free API credits exhausted",
      attributes: { balanceUsd: 0, exhausted: true },
    });
    expect(
      signals.get("ai:api-credit:anthropic")?.attributes,
    ).not.toHaveProperty("outstandingBalanceUsd");
  });

  test("warns on exhausted credits and unpaid balance due without counting debt as paid receipts", () => {
    const ledger = flagValueSchema("temporal-api-credit-ledger").parse(
      JSON.stringify({
        receiptsReconciledAt: now.toISOString(),
        credits: {
          openai: {
            balanceCents: 15_570,
            outstandingBalanceCents: 25,
            verifiedAt: hoursAgo(1),
          },
          anthropic: {
            balanceCents: 0,
            outstandingBalanceCents: 19,
            verifiedAt: hoursAgo(1),
            renewsAt: "2026-10-03T00:00:00Z",
          },
        },
        receipts: [],
      }),
    );
    const result = mapAi(ai({}), now, ledger);
    const signals = new Map(
      result.signals.map((signal) => [signal.id, signal]),
    );
    expect(signals.get("ai:api-credit:anthropic")).toMatchObject({
      severity: "warning",
      needsMe: true,
      title: "Anthropic free API credits exhausted ($0.19 balance due)",
      attributes: {
        provider: "anthropic",
        balanceUsd: 0,
        exhausted: true,
        outstandingBalanceUsd: 0.19,
        stale: false,
      },
    });
    expect(signals.get("ai:api-credit:openai")).toMatchObject({
      severity: "warning",
      needsMe: true,
      title: "OpenAI free API credits ($0.25 balance due)",
      attributes: {
        provider: "openai",
        balanceUsd: 155.7,
        exhausted: false,
        outstandingBalanceUsd: 0.25,
        stale: false,
      },
    });
    expect(
      result.metrics.find((m) => m.id === "ai.cash.top_ups_month_to_date_usd"),
    ).toMatchObject({ value: 0, severity: "ok" });
    expect(signals.has("ai:budget")).toBe(false);
  });
});

describe("ai project caps and verification", () => {
  test("tracks remaining allowance, cap verification status, and warns on unverified or exceeded active accounts", () => {
    const freshTs = Date.parse(hoursAgo(0.25)) / 1000;
    const result = mapAi(
      ai({
        billedFreshness: [
          sample(freshTs, { provider: "openai" }),
          sample(freshTs, { provider: "anthropic" }),
        ],
        billedMtd: [
          sample(11.35, {
            provider: "openai",
            account: "Temporal / renovate-enrichment",
          }),
          sample(12, { provider: "anthropic", account: "beta" }),
          sample(6.4, { provider: "anthropic", account: "prod" }),
          sample(4.25, { provider: "anthropic", account: "staging" }),
          sample(1.5, { provider: "anthropic", account: "mystery" }),
          sample(55.6, { provider: "anthropic", account: "default" }),
          sample(0, { provider: "anthropic", account: "hermes" }),
        ],
        projectCaps: [
          sample(30, {
            provider: "openai",
            account: "Temporal / renovate-enrichment",
            cap_status: "api-managed",
          }),
          sample(10, {
            provider: "anthropic",
            account: "prod",
            cap_status: "manually-verified",
          }),
          sample(10, {
            provider: "anthropic",
            account: "beta",
            cap_status: "manually-verified",
          }),
          sample(15, {
            provider: "anthropic",
            account: "staging",
            cap_status: "unverified",
          }),
          sample(20, {
            provider: "anthropic",
            account: "mystery",
            cap_status: "unknown-source",
          }),
        ],
      }),
      now,
    );
    const signals = new Map(
      result.signals.map((signal) => [signal.id, signal]),
    );
    expect(
      signals.get("ai:api-project-spend:openai:Temporal / renovate-enrichment"),
    ).toMatchObject({
      severity: "ok",
      needsMe: false,
      title: "Temporal / renovate-enrichment",
      attributes: {
        provider: "openai",
        account: "Temporal / renovate-enrichment",
        monthToDateUsd: 11.35,
        capUsd: 30,
        remainingUsd: 18.65,
        capStatus: "api-managed",
      },
    });
    expect(signals.get("ai:api-project-spend:anthropic:prod")).toMatchObject({
      severity: "ok",
      needsMe: false,
      title: "prod",
      attributes: {
        provider: "anthropic",
        account: "prod",
        monthToDateUsd: 6.4,
        capUsd: 10,
        remainingUsd: 3.6,
        capStatus: "manually-verified",
      },
    });
    expect(signals.get("ai:api-project-spend:anthropic:beta")).toMatchObject({
      severity: "warning",
      needsMe: true,
      title: "Anthropic beta: MTD spend ($12.00) exceeds $10.00 cap",
      attributes: {
        provider: "anthropic",
        account: "beta",
        monthToDateUsd: 12,
        capUsd: 10,
        remainingUsd: 0,
        capStatus: "manually-verified",
      },
    });
    expect(signals.get("ai:api-project-spend:anthropic:staging")).toMatchObject(
      {
        severity: "warning",
        needsMe: true,
        title: "Anthropic staging: unverified monthly cap ($4.25 MTD)",
        detail:
          "Active Anthropic billing account has $4.25 MTD spend against an unverified $15.00 monthly cap.",
        attributes: {
          provider: "anthropic",
          account: "staging",
          monthToDateUsd: 4.25,
          capUsd: 15,
          remainingUsd: 10.75,
          capStatus: "unverified",
        },
      },
    );
    expect(signals.get("ai:api-project-spend:anthropic:mystery")).toMatchObject(
      {
        severity: "warning",
        needsMe: true,
        title: "Anthropic mystery: unverified monthly cap ($1.50 MTD)",
        detail:
          "Active Anthropic billing account has $1.50 MTD spend against an unverified $20.00 monthly cap.",
        attributes: {
          provider: "anthropic",
          account: "mystery",
          monthToDateUsd: 1.5,
          capUsd: 20,
          remainingUsd: 18.5,
          capStatus: "unverified",
        },
      },
    );
    expect(signals.get("ai:api-project-spend:anthropic:default")).toMatchObject(
      {
        severity: "warning",
        needsMe: true,
        title: "Anthropic default: unverified monthly cap ($55.60 MTD)",
        attributes: {
          provider: "anthropic",
          account: "default",
          monthToDateUsd: 55.6,
          capStatus: "unverified",
        },
      },
    );
    expect(signals.get("ai:api-project-spend:anthropic:hermes")).toMatchObject({
      severity: "ok",
      needsMe: false,
      attributes: {
        provider: "anthropic",
        account: "hermes",
        monthToDateUsd: 0,
        capStatus: "unverified",
      },
    });
  });
});

describe("ai project identity and archived filtering", () => {
  test("preserves duplicate project names by id and excludes archived projects from active cap warnings", () => {
    const freshTs = Date.parse(hoursAgo(0.25)) / 1000;
    const result = mapAi(
      ai({
        billedFreshness: [sample(freshTs, { provider: "openai" })],
        billedMtd: [
          sample(5, {
            provider: "openai",
            account_id: "proj_scout_1",
            account: "Scout for LoL",
            account_status: "active",
          }),
          sample(2, {
            provider: "openai",
            account_id: "proj_scout_2",
            account: "Scout for LoL",
            account_status: "active",
          }),
          sample(12, {
            provider: "openai",
            account_id: "proj_old",
            account: "Scout for LoL",
            account_status: "archived",
          }),
        ],
        projectCaps: [
          sample(30, {
            provider: "openai",
            account_id: "proj_scout_1",
            account: "Scout for LoL",
            cap_status: "api-managed",
          }),
        ],
      }),
      now,
    );
    const signals = new Map(
      result.signals.map((signal) => [signal.id, signal]),
    );
    expect(signals.get("ai:api-provider-spend:openai")).toMatchObject({
      severity: "ok",
      attributes: { provider: "openai", monthToDateUsd: 19 },
    });
    expect(
      signals.get("ai:api-project-spend:openai:proj_scout_1"),
    ).toMatchObject({
      severity: "ok",
      needsMe: false,
      attributes: {
        provider: "openai",
        accountId: "proj_scout_1",
        account: "Scout for LoL",
        monthToDateUsd: 5,
        capUsd: 30,
        remainingUsd: 25,
        capStatus: "api-managed",
      },
    });
    expect(
      signals.get("ai:api-project-spend:openai:proj_scout_2"),
    ).toMatchObject({
      severity: "warning",
      needsMe: true,
      title: "OpenAI Scout for LoL: unverified monthly cap ($2.00 MTD)",
      attributes: {
        provider: "openai",
        accountId: "proj_scout_2",
        account: "Scout for LoL",
        monthToDateUsd: 2,
        capStatus: "unverified",
      },
    });
    expect(signals.has("ai:api-project-spend:openai:proj_old")).toBe(false);
  });
});

type QuotaSamples = Pick<AiSamples, "quotas" | "quotaResets">;

/** One quota window; `resetInHours` is relative to `now`, negative = passed. */
function quotaWindow(window: {
  provider: string;
  id: string;
  kind: string;
  usedRatio: number;
  resetInHours?: number;
}): QuotaSamples {
  const labels = { provider: window.provider, window_id: window.id };
  return {
    quotas: [sample(window.usedRatio, { ...labels, window_kind: window.kind })],
    quotaResets:
      window.resetInHours === undefined
        ? []
        : [
            sample(
              (now.getTime() + window.resetInHours * 3_600_000) / 1000,
              labels,
            ),
          ],
  };
}

const session = { id: "5h", kind: "session" };
const weekly = { id: "7d", kind: "weekly" };

function quotaResult(...windows: readonly QuotaSamples[]) {
  const result = mapAi(
    ai({
      quotas: windows.flatMap((window) => window.quotas),
      quotaResets: windows.flatMap((window) => window.quotaResets),
    }),
    now,
  );
  const max = result.metrics.find((m) => m.id === "ai.quota.max_used_ratio");
  return {
    signals: result.signals
      .filter((s) => s.kind === "quota-window")
      .map((s) => [s.id, s.severity, s.title]),
    metric: [max?.value, max?.severity],
  };
}

function unknownReset(id: string, usedRatio: number): QuotaSamples {
  return quotaWindow({ provider: "claude", id, kind: "weekly", usedRatio });
}

describe("ai quota windows", () => {
  test("thresholds apply to a window with no known reset", () => {
    expect(
      quotaResult(
        unknownReset("a", 0.5),
        unknownReset("b", 0.8),
        unknownReset("c", 0.97),
      ),
    ).toEqual({
      signals: [
        ["ai:quota:claude:a", "ok", "claude weekly: 50% used"],
        ["ai:quota:claude:b", "warning", "claude weekly: 80% used"],
        ["ai:quota:claude:c", "error", "claude weekly: 97% used"],
      ],
      metric: [0.97, "error"],
    });
  });

  test("an exhausted window whose reset has passed is a stale reading, not a problem", () => {
    const result = mapAi(
      ai(
        quotaWindow({
          provider: "claude",
          ...session,
          usedRatio: 1,
          resetInHours: -2,
        }),
      ),
      now,
    );
    expect(
      result.signals.filter((s) => s.kind === "quota-window"),
    ).toMatchObject([
      {
        id: "ai:quota:claude:5h",
        kind: "quota-window",
        severity: "info",
        needsMe: false,
        title: "claude session: reset since last reading (was 100%)",
        attributes: {
          provider: "claude",
          windowId: "5h",
          windowKind: "session",
          usedRatio: 1,
          resetsAt: "2026-09-24T10:00:00.000Z",
        },
      },
    ]);
    // The only window no longer exists, so there is no current reading.
    const max = result.metrics.find((m) => m.id === "ai.quota.max_used_ratio");
    expect([max?.value, max?.severity]).toEqual([null, "ok"]);
  });

  test("a healthy window whose reset has passed stays ok", () => {
    expect(
      quotaResult(
        quotaWindow({
          provider: "claude",
          ...session,
          usedRatio: 0.4,
          resetInHours: -2,
        }),
      ),
    ).toEqual({
      signals: [
        [
          "ai:quota:claude:5h",
          "ok",
          "claude session: reset since last reading (was 40%)",
        ],
      ],
      metric: [null, "ok"],
    });
  });

  test("an exhausted window resetting in three hours never raises the banner", () => {
    expect(
      quotaResult(
        quotaWindow({
          provider: "claude",
          ...session,
          usedRatio: 1,
          resetInHours: 3,
        }),
      ),
    ).toEqual({
      signals: [["ai:quota:claude:5h", "info", "claude session: 100% used"]],
      metric: [1, "info"],
    });
  });

  test("a weekly window at 96% three days before its reset is an error", () => {
    expect(
      quotaResult(
        quotaWindow({
          provider: "claude",
          ...weekly,
          usedRatio: 0.96,
          resetInHours: 3 * 24,
        }),
      ),
    ).toEqual({
      signals: [["ai:quota:claude:7d", "error", "claude weekly: 96% used"]],
      metric: [0.96, "error"],
    });
  });

  test("the metric reads only windows that still exist", () => {
    expect(
      quotaResult(
        // Stale: reset an hour ago, so its 100% is not the fullest window.
        quotaWindow({
          provider: "claude",
          ...session,
          usedRatio: 1,
          resetInHours: -1,
        }),
        // Fullest current window, but it clears by itself in three hours.
        quotaWindow({
          provider: "codex",
          ...session,
          usedRatio: 0.99,
          resetInHours: 3,
        }),
        // Less full, yet the only one that needs attention.
        quotaWindow({
          provider: "claude",
          ...weekly,
          usedRatio: 0.85,
          resetInHours: 3 * 24,
        }),
        quotaWindow({
          provider: "codex",
          ...weekly,
          usedRatio: 0.3,
          resetInHours: 5 * 24,
        }),
      ),
    ).toEqual({
      signals: [
        [
          "ai:quota:claude:5h",
          "info",
          "claude session: reset since last reading (was 100%)",
        ],
        ["ai:quota:codex:5h", "info", "codex session: 99% used"],
        ["ai:quota:claude:7d", "warning", "claude weekly: 85% used"],
        ["ai:quota:codex:7d", "ok", "codex weekly: 30% used"],
      ],
      metric: [0.99, "warning"],
    });
  });

  test("no quota windows at all is a null reading", () => {
    expect(quotaResult()).toEqual({ signals: [], metric: [null, "ok"] });
  });
});
