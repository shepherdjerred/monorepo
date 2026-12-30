import "@shepherdjerred/console-ui/styles/index.css";
import "@shepherdjerred/flags/client/styles.css";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  VIEWPORTS,
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type {
  FlagsExceptionsResponse,
  FlagsMetadataResponse,
} from "@shepherdjerred/feature-flags/flags-wire.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  choosePicker,
  deploymentList,
  mountApp,
  press,
  searchWritten,
  testTheme,
  typeText,
  unmountAll,
} from "@shepherdjerred/flags/client/app-harness.test-support.tsx";
import {
  deploymentOf,
  refuse,
  stubFlagsApi,
  type FlagsCall,
} from "@shepherdjerred/flags/client/flags-api.test-support.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const theme = testTheme();
const AUDIT_START = "2026-11-01T00:00:00.000Z";
const EXPERIMENT_ID = "3584a24c-648c-4b69-b892-59583fd2b749";

const bool = (key: string, on: boolean): FlagValue => ({
  type: "boolean",
  key,
  default: on,
  rollouts: [],
});

const targeted = (key: string): FlagValue => ({
  type: "boolean",
  key,
  default: false,
  rollouts: [
    { constraints: [{ property: "guild", value: "ops" }], result: true },
  ],
});

const documents: Readonly<
  Record<string, { id: string; revision: number; flags: FlagValue[] }>
> = {
  "scout/prod": {
    id: "scout/prod",
    revision: 5,
    flags: [
      bool("dares_enabled", true),
      targeted("scout_operations_console_enabled"),
      bool("voice_assistant_enabled", false),
      bool("parked_scout_flag", false),
    ],
  },
  "scout/beta": {
    id: "scout/beta",
    revision: 2,
    flags: [
      bool("dares_enabled", true),
      targeted("scout_operations_console_enabled"),
      bool("voice_assistant_enabled", true),
    ],
  },
  "delivery/prod": {
    id: "delivery/prod",
    revision: 9,
    flags: [bool("merge-train-enabled", false)],
  },
  "hub/prod": {
    id: "hub/prod",
    revision: 3,
    flags: [bool("hub_operator_entitlement", false)],
  },
};

const metadata: Readonly<Record<string, FlagsMetadataResponse>> = {
  "scout/prod": {
    deployment: "scout/prod",
    auditStartedAt: AUDIT_START,
    flags: [
      {
        key: "dares_enabled",
        purpose: "Turns on Dares for every guild",
        owner: "scout",
        namespace: "scout",
        source: "packages/scout-for-lol",
        declared: true,
        createdAt: "2026-11-01T00:00:00.000Z",
        createdAtBasis: "recorded",
        lastChangedAt: null,
        lastChangedBy: null,
      },
      {
        key: "scout_operations_console_enabled",
        purpose: "Gate the Scout operations console",
        owner: "scout",
        namespace: "scout",
        source: "packages/scout-for-lol",
        declared: true,
        exception: {
          status: "product_review",
          reason: "Ready on beta; awaiting owner sign-off for all guilds",
          whereToTest: "https://beta.scout-for-lol.com/ops",
          enableWhen: "Owner verifies ops console flows",
          issue: "AI-442",
          reviewBy: "2026-12-07",
        },
        createdAt: "2026-11-01T00:00:00.000Z",
        createdAtBasis: "recorded",
        lastChangedAt: null,
        lastChangedBy: null,
      },
      {
        key: "voice_assistant_enabled",
        purpose: "Enable voice assistant commands",
        owner: "scout",
        namespace: "scout",
        source: "packages/scout-for-lol",
        declared: true,
        exception: {
          status: "implementing",
          reason: "Awaiting live voice acceptance",
          whereToTest: "Scout beta Discord voice channel",
          enableWhen: "Voice acceptance passes",
          issue: "AI-510",
          experimentId: EXPERIMENT_ID,
          reviewBy: "2026-12-10",
        },
        createdAt: "2026-11-01T00:00:00.000Z",
        createdAtBasis: "recorded",
        lastChangedAt: null,
        lastChangedBy: null,
      },
      {
        key: "parked_scout_flag",
        purpose: "Deferred Scout feature",
        owner: "scout",
        namespace: "scout",
        source: "packages/scout-for-lol",
        declared: true,
        exception: {
          status: "parked",
          reason: "Deferred until next season",
          enableWhen: "Owner re-prioritizes",
          reviewBy: "2026-12-01",
        },
        createdAt: "2026-11-01T00:00:00.000Z",
        createdAtBasis: "recorded",
        lastChangedAt: null,
        lastChangedBy: null,
      },
    ],
  },
};

const exceptions: FlagsExceptionsResponse = {
  items: [
    {
      deployment: "delivery/prod",
      catalog: "delivery",
      stage: "prod",
      key: "merge-train-enabled",
      purpose: "Gate the Phase 1 Autonomous Merge Train",
      owner: "delivery",
      liveState: "off",
      betaState: null,
      exception: {
        status: "rollout_gated",
        reason: "Waiting on Phase 1 experiment guardrails",
        enableWhen: "Hub Experiment passes guardrails",
        issue: "AI-2022",
        experimentId: EXPERIMENT_ID,
        reviewBy: "2026-12-15",
      },
    },
    {
      deployment: "hub/prod",
      catalog: "hub",
      stage: "prod",
      key: "hub_operator_entitlement",
      purpose: "Restrict operator-only admin controls",
      owner: "hub",
      liveState: "off",
      betaState: null,
      exception: {
        status: "entitlement",
        reason: "Permanent operator entitlement",
      },
    },
    {
      deployment: "scout/beta",
      catalog: "scout",
      stage: "beta",
      key: "scout_operations_console_enabled",
      purpose: "Gate the Scout operations console",
      owner: "scout",
      liveState: "targeted",
      betaState: null,
      exception: {
        status: "beta_only",
        reason: "Retained beta targeting",
        enableWhen: "Beta consumer authorized",
        issue: "AI-442",
        reviewBy: "2026-12-07",
      },
    },
    {
      deployment: "scout/prod",
      catalog: "scout",
      stage: "prod",
      key: "parked_scout_flag",
      purpose: "Deferred Scout feature",
      owner: "scout",
      liveState: "off",
      betaState: "off",
      exception: {
        status: "parked",
        reason: "Deferred until next season",
        enableWhen: "Owner re-prioritizes",
        reviewBy: "2026-12-01",
      },
    },
    {
      deployment: "scout/prod",
      catalog: "scout",
      stage: "prod",
      key: "scout_operations_console_enabled",
      purpose: "Gate the Scout operations console",
      owner: "scout",
      liveState: "targeted",
      betaState: "targeted",
      exception: {
        status: "product_review",
        reason: "Ready on beta; awaiting owner sign-off for all guilds",
        whereToTest: "https://beta.scout-for-lol.com/ops",
        enableWhen: "Owner verifies ops console flows",
        issue: "AI-442",
        reviewBy: "2026-12-07",
      },
    },
    {
      deployment: "scout/prod",
      catalog: "scout",
      stage: "prod",
      key: "voice_assistant_enabled",
      purpose: "Enable voice assistant commands",
      owner: "scout",
      liveState: "off",
      betaState: "on",
      exception: {
        status: "implementing",
        reason: "Awaiting live voice acceptance",
        whereToTest: "Scout beta Discord voice channel",
        enableWhen: "Voice acceptance passes",
        issue: "AI-510",
        experimentId: EXPERIMENT_ID,
        reviewBy: "2026-12-10",
      },
    },
  ],
};

function stubApi(
  options: {
    readonly exceptionsFails?: boolean;
    readonly exceptionsResponse?: FlagsExceptionsResponse;
  } = {},
) {
  stubFlagsApi((call: FlagsCall) => {
    switch (call.path) {
      case "deployments.list": {
        return deploymentList(documents);
      }
      case "diff": {
        return { deployments: [] };
      }
      case "archive": {
        return { deployments: [] };
      }
      case "exceptions": {
        return options.exceptionsFails === true
          ? refuse("INTERNAL_SERVER_ERROR", "exceptions unavailable")
          : (options.exceptionsResponse ?? exceptions);
      }
      case "deployments.get": {
        return (
          documents[deploymentOf(call)] ??
          refuse("NOT_FOUND", "unknown deployment")
        );
      }
      case "deployments.metadata": {
        return (
          metadata[deploymentOf(call)] ??
          refuse("NOT_FOUND", "unknown deployment")
        );
      }
      case "flags.history": {
        return { entries: [], nextBefore: null, auditStartedAt: AUDIT_START };
      }
      case "flags.mentions": {
        return {
          deployment: deploymentOf(call),
          key: "",
          refs: [],
          items: [],
          sources: [],
        };
      }
      default: {
        return refuse("NOT_FOUND", `${call.path} is not served here`);
      }
    }
  });
}

const roots: Root[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  unmountAll(roots);
});

async function open(entry: string) {
  const app = await mountApp(entry, theme);
  roots.push(app.root);
  const query = (selector: string): Element => {
    const found = app.container.querySelector(selector);
    if (found === null) throw new Error(`nothing matches ${selector}`);
    return found;
  };
  const all = (selector: string): Element[] => [
    ...app.container.querySelectorAll(selector),
  ];
  const cells = () =>
    all("main dl dt").flatMap((term) =>
      term.parentElement === null
        ? []
        : [{ label: term.textContent, cell: term.parentElement }],
    );
  const stats = (): Record<string, string> =>
    Object.fromEntries(
      cells().map(({ label, cell }) => {
        const clone = cell.querySelector("dd")?.cloneNode(true);
        if (clone instanceof Element) {
          for (const hidden of clone.querySelectorAll(".ui-sr-only")) {
            hidden.remove();
          }
          return [label, clone.textContent];
        }
        return [label, ""];
      }),
    );
  return { ...app, query, all, stats };
}

test("/review renders summary figures, sidebar badge, actionable rows, links, and overdue highlights", async () => {
  stubApi();
  const page = await open("/review");
  expect(page.query("h1").textContent).toBe("Review");
  expect(document.title).toBe("Review · Flags");
  expect(page.query('nav a[href="/review"]').getAttribute("aria-current")).toBe(
    "page",
  );
  // Actionable = 1 product_review + 2 alerting overdue (voice_assistant_enabled, merge-train-enabled).
  expect(page.query('nav a[href="/review"]').textContent).toBe("Review3");

  expect(page.stats()).toEqual({
    "Product review": "1",
    Overdue: "2",
    Implementing: "1",
    "Rollout gated": "1",
    "Beta only": "1",
    Parked: "1",
    Entitlements: "1",
  });

  const rows = page.all("tbody tr");
  expect(rows.map((row) => row.querySelector("th a")?.textContent)).toEqual([
    "voice_assistant_enabled",
    "merge-train-enabled",
    "scout_operations_console_enabled",
  ]);
  expect(
    page.query('main .ui-filterbar-count[role="status"]').textContent,
  ).toBe("3 of 6 exceptions");

  // Voice assistant row: overdue implementing, beta state On, external issue + experiment links.
  const voiceRow = rows[0];
  if (voiceRow === undefined) throw new Error("missing voice row");
  expect(voiceRow.querySelector("th a")?.getAttribute("href")).toBe(
    "/scout/prod/voice_assistant_enabled",
  );
  expect(voiceRow.textContent).toContain("Beta: On");
  expect(voiceRow.textContent).toContain("Scout beta Discord voice channel");
  expect(voiceRow.textContent).toContain("2026-12-10 · Overdue");
  expect(
    voiceRow.querySelector(`a[href="${APP_HOSTS.tracker}/issues/AI-510"]`)
      ?.textContent,
  ).toBe("AI-510");
  expect(
    voiceRow.querySelector(
      `a[href="${APP_HOSTS.hub}/experiments/${EXPERIMENT_ID}"]`,
    )?.textContent,
  ).toContain(EXPERIMENT_ID.slice(0, 8));

  // Product review row: clickable https whereToTest link, not overdue.
  const opsRow = rows[2];
  if (opsRow === undefined) throw new Error("missing ops row");
  expect(
    opsRow
      .querySelector('a[href="https://beta.scout-for-lol.com/ops"]')
      ?.getAttribute("target"),
  ).toBe("_blank");
  expect(opsRow.textContent).not.toContain("Overdue");
});

test("/review filters by status, deployment, search, and clears filters", async () => {
  stubApi();
  const page = await open("/review");

  const statusTrigger = page.query('button[aria-label="Lifecycle status"]');
  if (!(statusTrigger instanceof HTMLElement)) {
    throw new TypeError("status trigger missing");
  }
  await choosePicker(statusTrigger, "All statuses6");
  expect(page.location()).toBe("/review?status=all");
  expect(page.all("tbody tr")).toHaveLength(6);

  const deploymentTrigger = page.query('button[aria-label="Deployment"]');
  if (!(deploymentTrigger instanceof HTMLElement)) {
    throw new TypeError("deployment trigger missing");
  }
  await choosePicker(deploymentTrigger, "scout/prod");
  expect(page.location()).toBe("/review?status=all&deployment=scout%2Fprod");
  expect(
    page.all("tbody tr").map((row) => row.querySelector("th a")?.textContent),
  ).toEqual([
    "voice_assistant_enabled",
    "scout_operations_console_enabled",
    "parked_scout_flag",
  ]);

  await typeText(page.query('input[type="search"]'), "next season");
  await searchWritten();
  expect(
    page.all("tbody tr").map((row) => row.querySelector("th a")?.textContent),
  ).toEqual(["parked_scout_flag"]);

  const clearButton = [
    ...page.container.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent.trim() === "Clear filters");
  if (clearButton === undefined) throw new Error("missing Clear filters");
  await press(clearButton);
  expect(page.location()).toBe("/review");
  expect(page.all("tbody tr")).toHaveLength(3);
});

test("/review builds flag and deployment links from deployment ID when it differs from catalog/stage", async () => {
  stubApi({
    exceptionsResponse: {
      items: [
        {
          deployment: "minecraft/tsmc",
          catalog: "the-storm",
          stage: "prod",
          key: "tsmc_learning_enabled",
          purpose: "Gate learning quests on The Storm",
          owner: "the-storm",
          liveState: "off",
          betaState: null,
          exception: {
            status: "product_review",
            reason: "Ready on tsmc; awaiting owner playtest",
            whereToTest: "tsmc server",
            enableWhen: "Playtest approved",
            issue: "AI-1900",
          },
        },
      ],
    },
  });
  const page = await open("/review");
  const row = page.query("tbody tr");
  expect(row.querySelector("th a")?.getAttribute("href")).toBe(
    "/minecraft/tsmc/tsmc_learning_enabled",
  );
  expect(
    row.querySelector('td[data-label="Deployment"] a')?.getAttribute("href"),
  ).toBe("/minecraft/tsmc");
});

test("/review shows a read failure when exceptions fail to load", async () => {
  stubApi({ exceptionsFails: true });
  const page = await open("/review");
  expect(page.query('[role="alert"]').textContent).toContain(
    "Flag exceptions failed to load: exceptions unavailable",
  );
});

test("FlagTable shows exception chips on off/targeted flags, filters by status, and matches exception text", async () => {
  stubApi();
  const page = await open("/scout/prod");
  const rowOf = (key: string) =>
    page
      .all("tbody tr")
      .find((row) => row.querySelector("th a")?.textContent === key);

  // On flag has no exception chip; off/targeted flags with exceptions show compact status chips.
  expect(rowOf("dares_enabled")?.querySelector(".ui-chip")).toBeNull();
  expect(
    rowOf("scout_operations_console_enabled")?.querySelector(".ui-chip")
      ?.textContent,
  ).toBe("Product review");
  expect(
    rowOf("voice_assistant_enabled")?.querySelector(".ui-chip")?.textContent,
  ).toBe("Implementing · overdue");
  expect(
    rowOf("parked_scout_flag")?.querySelector(".ui-chip")?.textContent,
  ).toBe("Parked");

  // Search matches exception metadata (whereToTest / issue / reason).
  await typeText(page.query('input[type="search"]'), "AI-510");
  expect(
    page.all("tbody tr").map((row) => row.querySelector("th a")?.textContent),
  ).toEqual(["voice_assistant_enabled"]);

  await typeText(page.query('input[type="search"]'), "");
  const filterTrigger = page.query('button[aria-label="Lifecycle status"]');
  if (!(filterTrigger instanceof HTMLElement)) {
    throw new TypeError("deployment status filter missing");
  }
  await choosePicker(filterTrigger, "Product review1");
  expect(
    page.all("tbody tr").map((row) => row.querySelector("th a")?.textContent),
  ).toEqual(["scout_operations_console_enabled"]);
});

test("FlagFacts renders lifecycle status, overdue indicator, test site, and external Tracker/Hub links", async () => {
  stubApi();
  const page = await open("/scout/prod/voice_assistant_enabled");
  const list = page.query('dl[aria-label="Flag details"]');
  const facts = new Map(
    [...list.querySelectorAll("dt")].map((term) => [
      term.textContent,
      term.nextElementSibling?.textContent ?? "",
    ]),
  );

  expect(facts.get("Lifecycle")).toContain("Implementing");
  expect(facts.get("Lifecycle")).toContain("Overdue");
  expect(facts.get("Reason")).toBe("Awaiting live voice acceptance");
  expect(facts.get("Where to test")).toBe("Scout beta Discord voice channel");
  expect(facts.get("Enable when")).toBe("Voice acceptance passes");
  expect(facts.get("Issue")).toBe("AI-510");
  expect(facts.get("Experiment")).toBe(EXPERIMENT_ID);
  expect(facts.get("Review by")).toBe("2026-12-10 (overdue)");

  expect(
    list.querySelector(`a[href="${APP_HOSTS.tracker}/issues/AI-510"]`),
  ).not.toBeNull();
  expect(
    list.querySelector(
      `a[href="${APP_HOSTS.hub}/experiments/${EXPERIMENT_ID}"]`,
    ),
  ).not.toBeNull();

  // Switch to the product_review flag with an https whereToTest URL.
  await press(
    page.query('table a[href="/scout/prod/scout_operations_console_enabled"]'),
  );
  const updatedList = page.query('dl[aria-label="Flag details"]');
  expect(
    updatedList
      .querySelector('a[href="https://beta.scout-for-lol.com/ops"]')
      ?.getAttribute("rel"),
  ).toBe("noreferrer");
});

test("/review has zero axe WCAG 2.2 AA violations and no horizontal overflow across desktop and mobile", async () => {
  stubApi();
  await open("/review");
  for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    await setViewport(viewport);
    expectNoHorizontalOverflow();
    await expectNoAxeViolations();
  }
  await setViewport(VIEWPORTS.desktop);
}, 20_000);
