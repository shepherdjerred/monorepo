import type { Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type {
  FlagsArchiveResponse,
  FlagsHistoryResponse,
  FlagsMetadataResponse,
} from "@shepherdjerred/feature-flags/flags-wire.ts";
import {
  deploymentList,
  mountApp,
  press,
  testTheme,
  typeText,
  unmountAll,
} from "@shepherdjerred/flags/client/app-harness.test-support.tsx";
import {
  deploymentOf,
  describeCall,
  refuse,
  stubFlagsApi,
  type FlagsCall,
} from "@shepherdjerred/flags/client/flags-api.test-support.ts";
import type { DiffViewProps } from "@shepherdjerred/flags/client/code.tsx";
import type { HistoryEntry } from "@shepherdjerred/flags/client/management-api.ts";
import { finalText, restoreCheck } from "./history-model.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The review dialog's Monaco diff, as its two texts.
vi.mock("@shepherdjerred/flags/client/monaco/diff-view.tsx", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ original, modified }: DiffViewProps) =>
      createElement("output", {
        className: "review-texts",
        "data-original": original,
        "data-modified": modified,
      }),
  };
});

const theme = testTheme();
const AUDIT_START = "2026-11-01T00:00:00.000Z";
const concurrency = "delivery-executor-concurrency";

const variant = (key: string, value: string): FlagValue => ({
  type: "variant",
  key,
  value,
});
const boolean = (key: string, on: boolean): FlagValue => ({
  type: "boolean",
  key,
  default: on,
  rollouts: [],
});

const documents: Readonly<
  Record<string, { id: string; revision: number; flags: FlagValue[] }>
> = {
  "scout/prod": {
    id: "scout/prod",
    revision: 7,
    flags: [
      boolean("dares_enabled", true),
      boolean("legacy_flag", false),
      boolean("old_flag", false),
      boolean("older_flag", true),
    ],
  },
  "delivery/prod": {
    id: "delivery/prod",
    revision: 12,
    flags: [variant(concurrency, "8")],
  },
};

type Meta = FlagsMetadataResponse["flags"][number];
const undeclared: Meta = {
  key: "legacy_flag",
  declared: false,
  createdAt: null,
  createdAtBasis: "unknown",
  lastChangedAt: null,
  lastChangedBy: null,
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
        namespace: "scout-for-lol",
        source: "packages/scout-for-lol",
        declared: true,
        createdAt: "2026-11-20T14:03:00.000Z",
        createdAtBasis: "recorded",
        lastChangedAt: "2026-11-21T09:00:00.000Z",
        lastChangedBy: { kind: "machine", id: "toolkit" },
      },
      undeclared,
      {
        ...undeclared,
        key: "old_flag",
        declared: true,
        createdAt: "2026-09-01T12:00:00.000Z",
        createdAtBasis: "first-declared",
      },
      {
        ...undeclared,
        key: "older_flag",
        declared: true,
        createdAt: "2026-08-25T12:00:00.000Z",
        createdAtBasis: "on-or-before",
      },
    ],
  },
  "delivery/prod": {
    deployment: "delivery/prod",
    auditStartedAt: AUDIT_START,
    flags: [
      {
        ...undeclared,
        key: concurrency,
        purpose: "How many executions Delivery runs at once",
        declared: true,
      },
    ],
  },
};

let nextId = 100;
function entry(
  action: HistoryEntry["action"],
  actor: HistoryEntry["actor"],
  [before, after]: readonly [unknown, unknown],
  revisionAfter = 1,
): FlagsHistoryResponse["entries"][number] {
  nextId -= 1;
  return {
    id: nextId,
    at: "2026-11-20T10:00:00.000Z",
    action,
    actor,
    revisionAfter,
    before,
    after,
  };
}

const operator = { kind: "human", id: "operator@example.test" } as const;
const toolkit = { kind: "machine", id: "toolkit" } as const;

/** Newest first: the stored value, an older value, then one the registry refuses. */
const concurrencyNewest = [
  entry(
    "update",
    operator,
    [variant(concurrency, "4"), variant(concurrency, "8")],
    11,
  ),
  entry(
    "update",
    toolkit,
    [variant(concurrency, "100"), variant(concurrency, "4")],
    9,
  ),
  entry(
    "update",
    { kind: "machine", id: "unknown" },
    [variant(concurrency, "2"), variant(concurrency, "100")],
    6,
  ),
];
const concurrencyOldest = [
  entry(
    "create",
    { kind: "system", id: "seed" },
    [null, { type: "variant", key: concurrency, value: 5 }],
    2,
  ),
];
const daresHistory = [
  entry(
    "create",
    { kind: "machine", id: "temporal-flag-inventory-sync" },
    [null, boolean("dares_enabled", false)],
    6,
  ),
  entry(
    "update",
    operator,
    [boolean("dares_enabled", true), variant("dares_enabled", "on")],
    5,
  ),
  entry("retire", operator, [boolean("dares_enabled", true), null], 4),
];

const HistoryInputSchema = z.object({
  key: z.string(),
  cursor: z.number().nullish(),
});

function historyPage(call: FlagsCall): FlagsHistoryResponse {
  const { key, cursor: before = null } = HistoryInputSchema.parse(call.input);
  const empty = { entries: [], nextBefore: null, auditStartedAt: AUDIT_START };
  if (key === concurrency) {
    return before === null
      ? {
          ...empty,
          entries: concurrencyNewest,
          nextBefore: concurrencyNewest.at(-1)?.id ?? null,
        }
      : { ...empty, entries: concurrencyOldest };
  }
  if (key === "dares_enabled") return { ...empty, entries: daresHistory };
  if (key === "retired_flag")
    return {
      ...empty,
      entries: [
        entry("retire", operator, [boolean("retired_flag", true), null], 3),
      ],
    };
  return empty;
}

const archive: FlagsArchiveResponse = {
  deployments: [
    {
      id: "scout/prod",
      flags: [
        {
          key: "gone_before_audit",
          retiredAt: null,
          retiredBy: null,
          final: null,
          revision: null,
          basis: "declared-retired",
        },
        {
          key: "retired_flag",
          retiredAt: "2026-11-22T08:30:00.000Z",
          retiredBy: operator,
          final: boolean("retired_flag", true),
          revision: 3,
          basis: "recorded",
        },
      ],
    },
    {
      id: "delivery/prod",
      flags: [
        {
          key: "delivery-old-limit",
          retiredAt: "2026-11-23T08:30:00.000Z",
          retiredBy: toolkit,
          final: variant("delivery-old-limit", "42"),
          revision: 10,
          basis: "recorded",
        },
      ],
    },
  ],
};

function serve(call: FlagsCall): unknown {
  switch (call.path) {
    case "deployments.list": {
      return deploymentList(documents);
    }
    case "diff": {
      return { deployments: [] };
    }
    case "archive": {
      return archive;
    }
    case "flags.history": {
      return historyPage(call);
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
    case "deployments.metadata": {
      return (
        metadata[deploymentOf(call)] ??
        refuse("NOT_FOUND", "unknown deployment")
      );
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

afterEach(() => {
  unmountAll(roots);
});

/** Serves the fixtures; records every call and each apply input. */
function stubFlags() {
  const calls: string[] = [];
  const applied: unknown[] = [];
  stubFlagsApi((call) => {
    calls.push(describeCall(call));
    if (call.path === "deployments.applyFlags") {
      applied.push(call.input);
      return { kind: "saved", revision: 13 };
    }
    return serve(call);
  });
  return { calls, applied };
}

/** The row and, while it is open, the row holding its diff and restore. */
function entryScope(row: HTMLElement): HTMLElement {
  const next = row.nextElementSibling;
  return next instanceof HTMLElement && next.dataset["action"] === undefined
    ? next
    : row;
}

/** A change row's expand button. */
function toggleOf(row: HTMLElement): HTMLButtonElement {
  const found = row.querySelector<HTMLButtonElement>("button[aria-expanded]");
  if (found === null) throw new Error("no toggle");
  return found;
}

async function open(path: string) {
  const { container, root } = await mountApp(path, theme);
  roots.push(root);
  const find = (selector: string): Element => {
    const found = container.querySelector(selector);
    if (found === null) throw new Error(`no ${selector}`);
    return found;
  };
  const textOf = (selector: string): string[] =>
    [...container.querySelectorAll(selector)].map((node) => node.textContent);
  const buttonNamed = (name: string, within: ParentNode = container) => {
    const found = [
      ...within.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent.trim() === name);
    if (found === undefined) throw new Error(`no button "${name}"`);
    return found;
  };
  /** One recorded change per row; an opened row's diff is the row after it. */
  const historyEntries = () => [
    ...container.querySelectorAll<HTMLElement>("tr[data-action]"),
  ];
  /** The flag details as label to value. */
  const facts = (): Map<string, string> => {
    const list = container.querySelector('dl[aria-label="Flag details"]');
    return new Map(
      [...(list?.querySelectorAll("dt") ?? [])].map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent ?? "",
      ]),
    );
  };
  return {
    container,
    find,
    textOf,
    buttonNamed,
    historyEntries,
    facts,
  };
}

test("the editor shows the inventory description, its chips and when the flag was added and changed", async () => {
  stubFlags();
  const page = await open("/scout/prod/dares_enabled");
  const facts = page.facts();
  expect(facts.get("Description")).toBe("Turns on Dares for every guild");
  expect([
    facts.get("Owner"),
    facts.get("Namespace"),
    facts.get("Source"),
  ]).toEqual(["scout", "scout-for-lol", "packages/scout-for-lol"]);
  expect(facts.has("Inventory")).toBe(false);
  expect(facts.get("Added")).toBe("Nov 20, 2026, 06:03 PT");
  expect(facts.get("Last changed")).toMatch(/^.+ ago by toolkit$/u);
});

test("a key missing from the inventory says so, and each added-time basis is worded", async () => {
  stubFlags();
  const page = await open("/scout/prod/legacy_flag");
  const facts = page.facts();
  expect(facts.get("Inventory")).toBe("Not declared in the inventory");
  expect(facts.has("Description")).toBe(false);
  expect(facts.get("Added")).toBe("Before audit (Oct 31, 2026, 17:00 PT)");
  expect(facts.has("Last changed")).toBe(false);
  // No recorded change means an empty timeline.
  expect(page.container.textContent).toContain(
    "No recorded changes since Oct 31, 2026, 17:00 PT.",
  );

  await press(page.find('table a[href="/scout/prod/old_flag"]'));
  expect(page.facts().get("Added")).toBe("First declared 2026-09-01");
  await press(page.find('table a[href="/scout/prod/older_flag"]'));
  expect(page.facts().get("Added")).toBe("On or before 2026-08-25");
});

test("the table shows descriptions under keys and its search matches them", async () => {
  stubFlags();
  const page = await open("/scout/prod");
  expect(page.find(".fl-desc").textContent).toBe(
    "Turns on Dares for every guild",
  );
  expect(page.find('input[type="search"]').getAttribute("placeholder")).toBe(
    "Filter flags by key or description",
  );
  await typeText(page.find('input[type="search"]'), "every GUILD");
  expect(page.textOf("table a")).toEqual(["dares_enabled"]);
  expect(page.find('main [role="status"]').textContent).toBe("1 of 4 flags");
});

test("history lists changes newest first, expands to a diff and loads older pages", async () => {
  const api = stubFlags();
  const page = await open(`/delivery/prod/${concurrency}`);
  const summaries = () => page.historyEntries().map((row) => row.textContent);
  expect(summaries()).toEqual([
    "Updatedoperator@example.testNov 20, 2026, 02:00 PTrev 11",
    "Updatedtoolkit" + "Nov 20, 2026, 02:00 PTrev 9",
    "Updatedunknown" + "Nov 20, 2026, 02:00 PTrev 6",
  ]);

  const [first] = page.historyEntries();
  if (first === undefined) throw new Error("no entries");
  const toggle = toggleOf(first);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(entryScope(first).querySelector(".fl-diff")).toBeNull();
  await press(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const changed = [
    ...entryScope(first).querySelectorAll(".fl-diff-text[data-sev]"),
  ].map((cell) => cell.textContent);
  expect(changed.some((text) => text.includes('"value": "4"'))).toBe(true);
  expect(changed.some((text) => text.includes('"value": "8"'))).toBe(true);

  await press(page.buttonNamed("Load older"));
  expect(api.calls).toContain(
    `flags.history delivery/prod ${concurrency} before=${String(concurrencyNewest.at(-1)?.id)}`,
  );
  expect(summaries().at(-1)).toBe("CreatedseedNov 20, 2026, 02:00 PTrev 2");
  expect(page.container.textContent).not.toContain("Load older");
});

test("restore is offered only for a valid, different version of the same flag", async () => {
  stubFlags();
  const page = await open(`/delivery/prod/${concurrency}`);
  await press(page.buttonNamed("Load older"));
  for (const row of page.historyEntries()) await press(toggleOf(row));
  const restores = page.historyEntries().map((row) => {
    const scope = entryScope(row);
    const button = page.buttonNamed("Restore this version", scope);
    return {
      disabled: button.disabled,
      hint: scope.querySelector("[data-restore] .ui-muted")?.textContent,
    };
  });
  expect(restores).toEqual([
    { disabled: true, hint: "This version is the stored value." },
    { disabled: false, hint: undefined },
    {
      disabled: true,
      hint: expect.stringContaining(
        "This version fails the value registry today:",
      ) as unknown,
    },
    {
      disabled: true,
      hint: "This version does not match today's flag schema.",
    },
  ]);
});

test("a retirement has no restore, and a version of another type cannot be restored", async () => {
  stubFlags();
  const page = await open("/scout/prod/dares_enabled");
  for (const row of page.historyEntries()) await press(toggleOf(row));
  const [created, retyped, retired] = page.historyEntries();
  if (created === undefined || retyped === undefined || retired === undefined)
    throw new Error("missing entries");
  expect(
    page.buttonNamed("Restore this version", entryScope(created)).disabled,
  ).toBe(false);
  expect(
    page.buttonNamed("Restore this version", entryScope(retyped)).title,
  ).toBe("This version is a variant flag; the stored flag is a boolean flag.");
  expect(retired.dataset["action"]).toBe("retire");
  expect(entryScope(retired).querySelector("[data-restore]")).toBeNull();
});

test("restore sets the draft, and saving it sends the editor's current revision", async () => {
  const api = stubFlags();
  const page = await open(`/delivery/prod/${concurrency}`);
  const older = page.historyEntries()[1];
  if (older === undefined) throw new Error("no older entry");
  await press(toggleOf(older));
  const scope = entryScope(older);
  await press(page.buttonNamed("Restore this version", scope));
  const input = page.find("main form input");
  expect(input instanceof HTMLInputElement ? input.value : "").toBe("4");
  expect(scope.querySelector('[role="status"]')?.textContent).toBe(
    "Loaded into the draft. Review save to write it.",
  );

  await press(page.buttonNamed("Review save"));
  const dialog = document.querySelector('[role="dialog"]');
  if (dialog === null) throw new Error("the review did not open");
  expect(dialog instanceof HTMLElement ? dialog.dataset["open"] : null).toBe(
    "",
  );
  await vi.waitFor(() => {
    expect(dialog.querySelector(".review-texts")).not.toBeNull();
  });
  const review = dialog.querySelector(".review-texts");
  if (review === null) throw new Error("no review texts");
  if (!(review instanceof HTMLElement)) throw new TypeError("no review");
  expect(review.dataset["original"]).toContain('"value": "8"');
  expect(review.dataset["modified"]).toContain('"value": "4"');

  const historyCall = `flags.history delivery/prod ${concurrency}`;
  const historyFetches = () =>
    api.calls.filter((call) => call === historyCall).length;
  const before = historyFetches();
  await press(page.buttonNamed("Save", dialog));
  // The document's revision (12), never the restored entry's (9).
  expect(api.applied).toEqual([
    {
      deployment: "delivery/prod",
      expectedRevision: 12,
      flags: [variant(concurrency, "4")],
    },
  ]);
  // A save refetches the timeline and the metadata.
  expect(historyFetches()).toBeGreaterThan(before);
  expect(
    api.calls.filter((call) => call === "deployments.metadata delivery/prod")
      .length,
  ).toBeGreaterThan(1);
});

test("the archive lists retired flags read-only, with their history inline", async () => {
  stubFlags();
  const page = await open("/archive");
  expect(page.find("h1").textContent).toBe("Archived");
  expect(document.title).toBe("Archived · Flags");
  expect(page.find('nav a[href="/archive"]').getAttribute("aria-current")).toBe(
    "page",
  );
  expect(page.find('nav a[href="/archive"]').textContent).toBe("Archived3");
  expect(page.find("[data-restore-hint]").textContent).toContain(
    "re-declare the key in managed-flag-inventory.json and remove it from retired-flag-declarations.ts",
  );
  expect(page.textOf("[data-archived-key]")).toEqual([
    "gone_before_audit",
    "retired_flag",
    "delivery-old-limit",
  ]);
  const [unrecorded, recorded, variantRow] = [
    ...page.container.querySelectorAll("[data-archived]"),
  ];
  expect(unrecorded?.textContent).toContain(
    "Retired before audit; final value not recorded.",
  );
  // Nothing was recorded for it, so there is no history to open.
  expect(unrecorded?.querySelector("button")).toBeNull();
  expect(recorded?.textContent).toContain(
    "Retired Nov 22, 2026, 00:30 PT by operator@example.test · rev 3",
  );
  expect(recorded?.querySelector("pre")?.textContent).toContain(
    '"default": true',
  );
  expect(variantRow?.querySelector("pre")?.textContent).toBe("42");

  if (recorded === undefined) throw new Error("no recorded row");
  await press(page.buttonNamed("History", recorded));
  expect(recorded.querySelector("tr[data-action]")?.textContent).toContain(
    "Retired",
  );
  // Read-only: nothing to restore, nothing to save.
  expect(page.container.querySelector("[data-restore]")).toBeNull();
  expect(page.container.querySelector("form")).toBeNull();
});

test("history helpers", () => {
  expect(finalText(variant("json-key-not-managed", "x"))).toBe("x");
  expect(
    restoreCheck(
      entry("update", toolkit, [null, variant("other_key", "1")]),
      variant(concurrency, "8"),
    ),
  ).toEqual({ ok: false, reason: "This version is for key other_key." });
});
