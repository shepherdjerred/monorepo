import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagsUsageResponse } from "@shepherdjerred/feature-flags/flags-wire.ts";
import {
  deploymentList,
  mountApp,
  testTheme,
  unmountAll,
} from "@shepherdjerred/flags/client/app-harness.test-support.tsx";
import {
  deploymentOf,
  refuse,
  stubFlagsApi,
  type FlagsCall,
} from "@shepherdjerred/flags/client/flags-api.test-support.ts";
import { groupReadSites, livenessOf, sourceUrl } from "./usage-panel.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const theme = testTheme();
const SINCE = "2026-11-26T10:00:00.000Z";
const lease = "delivery-lease-seconds";
const deliveryConfig = "packages/delivery/src/infrastructure/config.ts";

const variant = (key: string, value: string): FlagValue => ({
  type: "variant",
  key,
  value,
});
const boolean = (key: string): FlagValue => ({
  type: "boolean",
  key,
  default: true,
  rollouts: [],
});

const documents: Readonly<
  Record<string, { id: string; revision: number; flags: FlagValue[] }>
> = {
  "delivery/prod": {
    id: "delivery/prod",
    revision: 4,
    flags: [variant(lease, "120"), variant("delivery-unread", "1")],
  },
  "storm/prod": {
    id: "storm/prod",
    revision: 2,
    flags: [
      boolean("the-storm-crier-enabled"),
      boolean("the-storm-letters-enabled"),
    ],
  },
};

const usage: FlagsUsageResponse = {
  since: SINCE,
  deployments: [
    {
      id: "delivery/prod",
      lastFetchedAt: "2026-11-26T11:55:00.000Z",
      fetches200: 2,
      fetches304: 40,
    },
    { id: "storm/prod", lastFetchedAt: null, fetches200: 0, fetches304: 0 },
  ],
  evaluations: [
    {
      deployment: "storm/prod",
      key: "the-storm-crier-enabled",
      lastEvaluatedAt: "2026-11-26T11:00:00.000Z",
      count: 3,
    },
  ],
  static: {
    version: 1,
    flags: {
      [lease]: [
        {
          package: "@shepherdjerred/delivery",
          file: deliveryConfig,
          kind: "call-argument",
          count: 2,
        },
        {
          package: "@shepherdjerred/delivery",
          file: deliveryConfig,
          kind: "config-flag-name",
          count: 1,
        },
        {
          package: "@shepherdjerred/toolkit",
          file: "packages/toolkit/src/lib/flags/lease.ts",
          kind: "constant",
          count: 1,
        },
        {
          package: "@shepherdjerred/delivery",
          file: "packages/delivery/src/app/lease.ts",
          kind: "array-element",
          count: 1,
        },
      ],
      "the-storm-crier-enabled": [
        {
          package: "the-storm",
          file: "packages/the-storm/src/main/java/Crier.java",
          kind: "java",
          count: 1,
        },
      ],
      "the-storm-letters-enabled": [
        {
          package: "the-storm",
          file: "packages/the-storm/src/main/java/Letters.java",
          kind: "java",
          count: 1,
        },
      ],
    },
    unreferenced: ["delivery-unread"],
  },
};

function serve(call: FlagsCall): unknown {
  switch (call.path) {
    case "deployments.list": {
      return deploymentList(documents);
    }
    case "diff": {
      return { deployments: [] };
    }
    case "usage": {
      return usage;
    }
    case "flags.history": {
      return { entries: [], nextBefore: null, auditStartedAt: SINCE };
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
    case "deployments.get": {
      return (
        documents[deploymentOf(call)] ??
        refuse("NOT_FOUND", "unknown deployment")
      );
    }
    default: {
      return refuse("NOT_FOUND", `${call.path} is not served here`);
    }
  }
}

const roots: Root[] = [];

// The fixtures are dated, and the page words them against the current time.
// Pin only `Date`, so promises and React's scheduling still run for real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  unmountAll(roots);
});

async function open(path: string) {
  stubFlagsApi(serve);
  const { container, root } = await mountApp(path, theme);
  roots.push(root);
  const find = (selector: string): Element => {
    const found = container.querySelector(selector);
    if (found === null) throw new Error(`no ${selector}`);
    return found;
  };
  return { container, find };
}

/** The "Read by" section: the one headed `h3` "Read by". */
function readBy(page: Awaited<ReturnType<typeof open>>): Element {
  const found = [...page.container.querySelectorAll("section")].find(
    (candidate) => candidate.querySelector("h3")?.textContent === "Read by",
  );
  if (found === undefined) throw new Error("no Read by section");
  return found;
}

test("Read by groups a key's read sites by package, links each file and names its kinds", async () => {
  const page = await open(`/delivery/prod/${lease}`);
  const panel = readBy(page);
  expect(panel.querySelector("h3")?.textContent).toBe("Read by");
  const packages = [...panel.querySelectorAll("tr th[colspan]")].map(
    (node) => node.textContent,
  );
  expect(packages).toEqual([
    "@shepherdjerred/delivery",
    "@shepherdjerred/toolkit",
  ]);
  const files = [...panel.querySelectorAll<HTMLElement>("tbody tr")].filter(
    (row) => row.querySelector("a") !== null,
  );
  expect(files.map((row) => row.querySelector("a")?.textContent)).toEqual([
    "packages/delivery/src/app/lease.ts",
    deliveryConfig,
    "packages/toolkit/src/lib/flags/lease.ts",
  ]);
  const config = files[1];
  expect(config?.querySelector("a")?.getAttribute("href")).toBe(
    `https://github.com/shepherdjerred/monorepo/blob/main/${deliveryConfig}`,
  );
  expect(config?.querySelector("a")?.getAttribute("rel")).toBe("noreferrer");
  expect(
    [...(config?.querySelectorAll("td:last-child .ui-chip") ?? [])].map(
      (node) => node.textContent,
    ),
  ).toEqual(["call-argument ×2", "config-flag-name"]);
  // A TypeScript-read key has no Java evaluation line.
  expect(panel.querySelector("[data-java-evaluation]")).toBeNull();
});

test("a key without a read site says no static reference was found, never unused", async () => {
  const page = await open("/delivery/prod/delivery-unread");
  const panel = readBy(page);
  expect(panel.textContent).toContain("No static reference found");
  expect(panel.textContent.toLowerCase()).not.toContain("unused");
});

test("the deployment heading says when a consumer last fetched it, or since when none has", async () => {
  const page = await open("/delivery/prod");
  expect(page.find("header .fl-liveness").textContent).toBe(
    "Last fetched 5m ago",
  );
  expect(page.find("header .fl-liveness").getAttribute("title")).toBe(
    "2 full, 40 not modified since Nov 26, 2026, 02:00 PT",
  );

  const storm = await open("/storm/prod");
  expect(storm.find("header .fl-liveness").textContent).toBe(
    "No consumer fetch since Nov 26, 2026, 02:00 PT",
  );
});

test("a Java-read key shows its last evaluation, or since when none was seen", async () => {
  const crier = await open("/storm/prod/the-storm-crier-enabled");
  expect(crier.find("[data-java-evaluation]").textContent).toBe(
    "Last evaluated by the Java client 1h ago",
  );
  const letters = await open("/storm/prod/the-storm-letters-enabled");
  expect(letters.find("[data-java-evaluation]").textContent).toBe(
    "No Java client evaluation since Nov 26, 2026, 02:00 PT",
  );
});

test("overview cards show each deployment's liveness", async () => {
  const page = await open("/");
  expect(
    [...page.container.querySelectorAll("td .fl-liveness")].map(
      (node) => node.textContent,
    ),
  ).toEqual(["5m ago", "None since Nov 26, 2026, 02:00 PT"]);
});

test("the helpers group, link and word liveness", () => {
  expect(sourceUrl("packages/a b/c.ts")).toBe(
    "https://github.com/shepherdjerred/monorepo/blob/main/packages/a%20b/c.ts",
  );
  expect(groupReadSites([])).toEqual([]);
  expect(livenessOf(usage, "nope/prod")).toBeUndefined();
  expect(livenessOf(usage, "delivery/prod")).toEqual({
    lastFetchedAt: "2026-11-26T11:55:00.000Z",
    counts: "2 full, 40 not modified since Nov 26, 2026, 02:00 PT",
  });
});
