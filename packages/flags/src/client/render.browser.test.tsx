import "@shepherdjerred/console-ui/styles/index.css";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import { renderWithRouter } from "@shepherdjerred/console-client/testing";
import { afterEach, expect, test, vi } from "vitest";
import {
  createThemeStore,
  type ThemeEnvironment,
} from "@shepherdjerred/console-ui";
import {
  assertOptionAShellResponsiveAndAccessible,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { validateVariantValue } from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import {
  byId,
  choosePicker,
  deploymentList,
  mountApp,
  openPicker,
  pickerOptions,
  searchWritten,
  settle,
  unmountAll,
} from "./app-harness.test-support.tsx";
import {
  describeCall,
  deploymentOf,
  refuse,
  stubFlagsApi,
} from "./flags-api.test-support.ts";
import type { DiffViewProps, JsonEditorProps } from "./code.tsx";
import { ConflictBanner } from "./conflict-banner.tsx";
import { FlagTable } from "./flag-table.tsx";
import { FlagsShell } from "./shell.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Monaco needs a real browser; the lazy editor and diff are stood in for by
// a textarea and two <pre> blocks with the same props.
vi.mock("./monaco/json-editor.tsx", async () => {
  const { createElement } = await import("react");
  return {
    default: (props: JsonEditorProps) =>
      createElement("textarea", {
        className: "json-stand-in",
        "aria-label": props.label,
        "aria-invalid": props.invalid ? true : undefined,
        "aria-describedby": props.describedBy,
        "data-schema": JSON.stringify(props.schema),
        value: props.value,
        onChange: (event: { target: { value: string } }) => {
          props.onChange(event.target.value);
        },
      }),
  };
});
vi.mock("./monaco/diff-view.tsx", async () => {
  const { createElement } = await import("react");
  return {
    default: (props: DiffViewProps) =>
      createElement(
        "div",
        { className: "diff-stand-in" },
        createElement("pre", { "data-side": "original" }, props.original),
        createElement("pre", { "data-side": "modified" }, props.modified),
      ),
  };
});

const noop = (): void => {
  // The theme store's environment never fires events here.
};

/** Static markup inside a router, which `<Link>` needs. */
function staticHtml(node: ReactNode): string {
  return renderWithRouter(node, { queryClient: new QueryClient() });
}
const environment: ThemeEnvironment = {
  storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
  darkQuery: { matches: false, addEventListener: noop },
  root: { dataset: {} },
  onStorage: noop,
};
const theme = createThemeStore("ops-theme", environment);

const ids = ["scout/beta", "scout/prod", "golink/prod", "tracker/prod"];
const counts = new Map([
  ["scout/prod", 45],
  ["golink/prod", 3],
]);

test("the sidebar groups Beta and Prod and marks the selected deployment", () => {
  const html = staticHtml(
    <FlagsShell
      ids={ids}
      counts={counts}
      route={{ catalog: "scout", stage: "prod" }}
      theme={theme}
    >
      <main id="main" />
    </FlagsShell>,
  );
  expect(html).toContain("Flags");
  expect(html).toContain('class="ui-rail"');
  expect(html).toContain('aria-label="Platform consoles"');
  // Prod-only catalogs are plain rows; scout is its own labelled group.
  expect(html).toMatch(/>Deployments<\/p>/);
  expect(html).toMatch(/>scout<\/p>/);
  expect(html).toMatch(/>golink<\/span><span class="ui-nav-count">3</);
  expect(html).toMatch(/>Beta<\/span>/);
  expect(html).toMatch(/>Prod<\/span><span class="ui-nav-count">45</);
  // Only the selected deployment is aria-current inside the sidebar (the
  // platform rail separately marks the active Flags console as current).
  const sidebarHtml = /<aside[^>]*>[\s\S]*?<\/aside>/.exec(html)?.[0] ?? "";
  expect(sidebarHtml.match(/aria-current="page"/g)).toHaveLength(1);
  expect(sidebarHtml).toMatch(
    /href="\/scout\/prod"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/scout\/prod"/,
  );
  expect(html).toContain("Theme");
});

const flags: FlagValue[] = [
  { type: "boolean", key: "on_flag", default: true, rollouts: [] },
  { type: "boolean", key: "off_flag", default: false, rollouts: [] },
  {
    type: "boolean",
    key: "targeted_flag",
    default: false,
    rollouts: [
      { constraints: [{ property: "user", value: "1" }], result: true },
    ],
  },
  { type: "variant", key: "budget", value: "20000000" },
];

test("the flag table shows state words, mono variant values and the selected row", () => {
  const html = staticHtml(
    <FlagTable
      catalog="scout"
      stage="prod"
      flags={flags}
      selectedKey="off_flag"
      query="flag"
    />,
  );
  // Status glyphs: On is ok, Off is neutral, Targeted is info.
  expect(html).toMatch(/class="ui-glyph" data-sev="ok">.*?On<\/span>/);
  expect(html).toMatch(/class="ui-glyph" data-sev="unknown">.*?Off<\/span>/);
  expect(html).toMatch(/class="ui-glyph" data-sev="info">.*?Targeted<\/span>/);
  expect(html).toContain('title="20000000">20000000<');
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toContain('href="/scout/prod/off_flag?q=flag"');
  expect(html).toContain('<td class="ui-muted" data-label="Type">variant</td>');
});

test("the conflict banner shows both versions and offers theirs when it exists", () => {
  const theirs: FlagValue = {
    type: "boolean",
    key: "on_flag",
    default: false,
    rollouts: [],
  };
  const draft: FlagValue = { ...theirs, default: true };
  const html = staticHtml(
    <ConflictBanner
      revision={7}
      theirs={theirs}
      draft={draft}
      onLoadTheirs={noop}
    />,
  );
  expect(html).toContain('role="alert"');
  expect(html).toContain("Revision conflict");
  expect(html).toContain("revision 7");
  expect(html).toContain("Their flag (before) against your draft (after).");
  // Until the diff chunk loads, the draft shows as plain text.
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain("Load their version");

  const gone = staticHtml(
    <ConflictBanner
      revision={8}
      theirs={undefined}
      draft={draft}
      onLoadTheirs={noop}
    />,
  );
  expect(gone).toContain("This flag is gone from their document.");
  expect(gone).not.toContain("Load their version");
});

test("the narrow-width top bar keeps the brand, search and the menu alongside the platform rail", () => {
  const html = staticHtml(
    <FlagsShell
      ids={ids}
      counts={counts}
      route={{ catalog: "scout", stage: "prod" }}
      theme={theme}
    >
      <main id="main" />
    </FlagsShell>,
  );
  expect(html).toContain('class="ui-topbar-brand"');
  expect(html).toContain('aria-label="Platform consoles"');
  expect(html).toMatch(/aria-label="All \d+ consoles"/);
  expect(html).toContain('aria-label="Open navigation"');
  expect(html).toContain('aria-label="Search deployments and flags"');
  expect(html).toContain("Theme: system");
});

// ---- Client-side navigation, rendered in jsdom against a stubbed API ----

const documents: Readonly<
  Record<
    string,
    {
      readonly id: string;
      readonly revision: number;
      readonly flags: readonly FlagValue[];
    }
  >
> = {
  "scout/prod": {
    id: "scout/prod",
    revision: 4,
    flags: [...flags, { type: "variant", key: "model", value: "luna" }],
  },
  "scout/beta": {
    id: "scout/beta",
    revision: 2,
    flags: [
      { type: "variant", key: "budget", value: "500" },
      { type: "variant", key: "scout-report-ai-model", value: "gpt-5.5" },
      { type: "variant", key: "scout-explore-model", value: "my-local-model" },
    ],
  },
  "golink/prod": {
    id: "golink/prod",
    revision: 9,
    flags: [{ type: "boolean", key: "debug", default: false, rollouts: [] }],
  },
  "delivery/prod": {
    id: "delivery/prod",
    revision: 12,
    flags: [
      {
        type: "variant",
        key: "delivery-enabled-environments",
        value: '["beta","prod"]',
      },
      { type: "variant", key: "delivery-executor-concurrency", value: "8" },
    ],
  },
  "storm/prod": {
    id: "storm/prod",
    revision: 3,
    flags: [
      { type: "variant", key: "storm-brain-model", value: "gpt-6.1-sol" },
      { type: "variant", key: "storm-forum-season", value: "winter" },
    ],
  },
};

const roots: Root[] = [];

afterEach(() => {
  // Unmounted, so an earlier test's popups and focus managers are gone.
  unmountAll(roots);
});

/**
 * Serves the deployment list and documents. Every call is recorded as
 * `describeCall` writes it; `hold(call)` keeps that call's answer back until
 * the returned release runs.
 */
function stubApi(
  options: { readonly apply?: (input: unknown) => unknown } = {},
) {
  const calls: string[] = [];
  const applied: unknown[] = [];
  const held = new Map<string, Promise<undefined>>();
  stubFlagsApi(async (call) => {
    const described = describeCall(call);
    calls.push(described);
    await held.get(described);
    switch (call.path) {
      case "deployments.applyFlags": {
        applied.push(call.input);
        return options.apply?.(call.input) ?? { kind: "saved", revision: 99 };
      }
      case "deployments.list": {
        return deploymentList(documents);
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
  });
  return {
    calls,
    applied,
    hold(call: string): () => Promise<void> {
      const gate = Promise.withResolvers<undefined>();
      held.set(call, gate.promise);
      return async () => {
        await act(async () => {
          gate.resolve(undefined);
          await Promise.resolve();
        });
        await settle();
      };
    },
  };
}

let navigateApp: ((href: string) => Promise<void>) | undefined;

async function mount(entry: string) {
  const app = await mountApp(entry, theme);
  const { container } = app;
  roots.push(app.root);
  navigateApp = app.navigate;
  const query = (selector: string): Element => {
    const found = container.querySelector(selector);
    if (found === null) throw new Error(`nothing matches ${selector}`);
    return found;
  };
  const input = (selector: string): HTMLInputElement => {
    const found = query(selector);
    if (!(found instanceof HTMLInputElement))
      throw new TypeError(`${selector} is not an input`);
    return found;
  };
  const link = (text: string, within = "main"): HTMLAnchorElement => {
    const found = [
      ...container.querySelectorAll<HTMLAnchorElement>(`${within} a`),
    ].find((anchor) => anchor.textContent.includes(text));
    if (found === undefined) throw new Error(`no ${within} link "${text}"`);
    return found;
  };
  /** The control a visible label names. */
  const labelled = (text: string): HTMLElement => {
    const label = [...container.querySelectorAll("label")].find(
      (candidate) => candidate.textContent === text,
    );
    const found = label === undefined ? null : byId(label.htmlFor);
    if (found === null) throw new Error(`no control labelled "${text}"`);
    return found;
  };
  const sectionTitles = (): (string | null)[] =>
    [...container.querySelectorAll("h2")].map((title) => title.textContent);
  return {
    container,
    query,
    input,
    labelled,
    sectionTitles,
    dialog: (): HTMLElement => {
      const found = document.querySelector<HTMLElement>('[role="dialog"]');
      if (found === null) throw new Error("no dialog is open");
      return found;
    },
    element: (selector: string): HTMLElement => {
      const found = query(selector);
      if (!(found instanceof HTMLElement))
        throw new TypeError(`${selector} is not an element`);
      return found;
    },
    link,
    location: app.location,
    heading: () => query("h1").textContent,
  };
}

/**
 * Clicks like a user and reports whether the page kept the click: a link the
 * router handles cancels the browser's default document navigation.
 */
async function click(element: HTMLElement): Promise<boolean> {
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    button: 0,
  });
  await act(async () => {
    element.dispatchEvent(event);
    await Promise.resolve();
  });
  await settle();
  return event.defaultPrevented;
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    // The prototype's setter, so React's value tracker sees a real change.
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}

async function navigate(to: string): Promise<void> {
  if (navigateApp === undefined) throw new Error("no app is mounted");
  await navigateApp(to);
}

function documentCalls(calls: readonly string[], id: string): number {
  return calls.filter((call) => call === `deployments.get ${id}`).length;
}

test("the sidebar and flag rows navigate in the page and a flag reuses its deployment's document", async () => {
  const api = stubApi();
  const page = await mount("/");
  expect(page.heading()).toBe("Deployments");
  expect(document.title).toBe("Flags");

  expect(await click(page.link("golink", "nav"))).toBe(true);
  expect(page.location()).toBe("/golink/prod");
  expect(page.heading()).toBe("golink / Prod");
  expect(document.title).toBe("golink/prod · Flags");
  expect(page.link("golink", "nav").getAttribute("aria-current")).toBe("page");

  expect(await click(page.link("debug", "table"))).toBe(true);
  expect(page.location()).toBe("/golink/prod/debug");
  expect(page.sectionTitles()).toEqual(["Flags", "debug"]);
  expect(document.title).toBe("debug · golink/prod · Flags");
  expect(page.query("table a[aria-current=page]").textContent).toBe("debug");

  // The list, the deployment and the flag came from one fetch each.
  expect(api.calls.filter((call) => call === "deployments.list")).toHaveLength(
    1,
  );
  expect(documentCalls(api.calls, "golink/prod")).toBe(1);
});

test("the search lives in ?q= and survives choosing a flag and going back", async () => {
  stubApi();
  const page = await mount("/scout/prod");
  const search = () => page.input('input[type="search"]');

  await type(search(), "flag ");
  // The list filters at once; the URL follows once typing pauses.
  expect(page.query('main [role="status"]').textContent).toBe("3 of 5 flags");
  expect(page.location()).toBe("/scout/prod");
  await searchWritten();
  expect(page.location()).toBe("/scout/prod?q=flag+");
  expect(search().value).toBe("flag ");
  expect(page.query('main [role="status"]').textContent).toBe("3 of 5 flags");

  expect(await click(page.link("off_flag", "table"))).toBe(true);
  expect(page.location()).toBe("/scout/prod/off_flag?q=flag");
  expect(search().value).toBe("flag");
  expect(page.query('main [role="status"]').textContent).toBe("3 of 5 flags");

  expect(await click(page.link("All flags"))).toBe(true);
  expect(page.location()).toBe("/scout/prod?q=flag");
  expect(search().value).toBe("flag");

  await type(search(), "");
  await searchWritten();
  expect(page.location()).toBe("/scout/prod");
});

test("a numeric ?q= stays text, and a pending search write never follows a navigation", async () => {
  stubApi();
  const page = await mount("/scout/prod?q=123");
  const search = () => page.input('input[type="search"]');
  expect(search().value).toBe("123");

  await type(search(), "on");
  expect(await click(page.link("on_flag", "table"))).toBe(true);
  expect(page.location()).toBe("/scout/prod/on_flag?q=on");
  await searchWritten();
  expect(page.location()).toBe("/scout/prod/on_flag?q=on");

  // Back in another deployment, the field shows that page's (empty) search.
  await navigate("/golink/prod");
  expect(search().value).toBe("");
});

test("the editor draft resets when the flag or the deployment changes", async () => {
  const api = stubApi();
  const page = await mount("/scout/beta/budget");
  const value = () => page.input("main form input");
  expect(value().value).toBe("500");

  await navigate("/scout/prod/budget");
  expect(value().value).toBe("20000000");
  await type(value(), "draft");
  expect(value().value).toBe("draft");

  // Same flag key, already-loaded deployment: the editor must not keep the draft.
  await navigate("/scout/beta/budget");
  expect(value().value).toBe("500");

  await navigate("/scout/prod/budget");
  await type(value(), "draft");
  await click(page.link("model", "table"));
  expect(value().value).toBe("luna");
  await click(page.link("budget", "table"));
  expect(value().value).toBe("20000000");

  expect(documentCalls(api.calls, "scout/prod")).toBe(1);
  expect(documentCalls(api.calls, "scout/beta")).toBe(1);
});

test("switching deployments keeps the previous table, busy, under the new header", async () => {
  const api = stubApi();
  const page = await mount("/scout/prod/on_flag");
  const release = api.hold("deployments.get golink/prod");

  await click(page.link("golink", "nav"));
  expect(page.location()).toBe("/golink/prod");
  expect(page.heading()).toBe("golink / Prod");
  expect(document.title).toBe("golink/prod · Flags");
  expect(page.query("[data-revision]").textContent).toBe("Loading…");
  expect(page.query("main [aria-busy]").getAttribute("aria-busy")).toBe("true");
  expect(page.query("main [inert]").hasAttribute("inert")).toBe(true);
  // The kept rows still link to the deployment they belong to.
  expect(page.link("on_flag", "table").getAttribute("href")).toBe(
    "/scout/prod/on_flag",
  );

  await release();
  expect(page.container.querySelector("main [aria-busy]")).toBeNull();
  expect(page.query("[data-revision]").textContent).toBe("Revision 9");
  expect(page.link("debug", "table").getAttribute("href")).toBe(
    "/golink/prod/debug",
  );
  expect(page.container.querySelectorAll("table a")).toHaveLength(1);
});

test("the narrow-width drawer lists the views and deployments and closes on navigating", async () => {
  stubApi();
  const page = await mount("/scout/prod");
  await click(page.element('button[aria-label="Open navigation"]'));
  const drawer = document.querySelector('[role="dialog"]');
  if (drawer === null) throw new Error("the drawer did not open");
  expect(
    [...drawer.querySelectorAll("nav p")].map((l) => l.textContent),
  ).toEqual(["Views", "Deployments", "scout"]);
  const golink = [...drawer.querySelectorAll<HTMLAnchorElement>("a")].find(
    (anchor) => anchor.textContent.includes("golink"),
  );
  if (golink === undefined) throw new Error("no golink row in the drawer");
  expect(await click(golink)).toBe(true);
  expect(page.location()).toBe("/golink/prod");
  expect(page.heading()).toBe("golink / Prod");
  await vi.waitFor(() => {
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

test("an encoded flag key is decoded from the route", async () => {
  stubApi();
  const page = await mount("/scout/prod");
  await navigate("/scout/prod/on%5Fflag");
  expect(page.sectionTitles()).toEqual(["Flags", "on_flag"]);
});

// ---- The editor's Form and JSON modes over one draft ----

async function typeInto(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<void> {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Reflect.set(prototype, "value", value, element);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}

type Page = Awaited<ReturnType<typeof mount>>;

function jsonEditor(page: Page): HTMLTextAreaElement {
  const found = page.query("textarea.json-stand-in");
  if (!(found instanceof HTMLTextAreaElement))
    throw new TypeError("the JSON editor is not a textarea");
  return found;
}

/** The button a dialog (or any scope) shows with exactly this text. */
function buttonIn(scope: ParentNode, name: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent.trim() === name,
  );
  if (found === undefined) throw new Error(`no button "${name}"`);
  return found;
}

function button(page: Page, selector: string): HTMLButtonElement {
  const found = page.query(selector);
  if (!(found instanceof HTMLButtonElement))
    throw new TypeError(`${selector} is not a button`);
  return found;
}

const MODE_GROUP = '[role="radiogroup"][aria-label="Edit as"]';

function modeButton(page: Page, label: "Form" | "JSON"): HTMLButtonElement {
  const found = [
    ...page.container.querySelectorAll<HTMLButtonElement>(
      `${MODE_GROUP} [role="radio"]`,
    ),
  ].find((candidate) => candidate.textContent === label);
  if (found === undefined) throw new Error(`no ${label} mode`);
  return found;
}

function checkedMode(page: Page): string {
  return page.query(`${MODE_GROUP} [aria-checked="true"]`).textContent;
}

const review = (page: Page) => button(page, 'main form button[type="submit"]');
const PROBLEMS = 'ul[aria-label="Problems"]';
const issueText = (page: Page) => page.query(PROBLEMS).textContent;

function registryMessage(
  key: "delivery-enabled-environments" | "delivery-executor-concurrency",
  raw: string,
): string {
  const validation = validateVariantValue(key, raw);
  if (validation.ok) throw new Error(`${raw} is valid for ${key}`);
  const first = validation.issues[0];
  if (first === undefined) throw new Error("no issues");
  return first.message;
}

test("a JSON-encoded variant opens in JSON mode on its pretty-printed decoded value", async () => {
  stubApi();
  const page = await mount("/delivery/prod/delivery-enabled-environments");
  expect(checkedMode(page)).toBe("JSON");
  await vi.waitFor(() => {
    expect(
      page.container.querySelector("textarea.json-stand-in"),
    ).not.toBeNull();
  });
  const editor = jsonEditor(page);
  expect(editor.value).toBe('[\n  "beta",\n  "prod"\n]');
  // Monaco validates against the key's generated JSON Schema.
  expect(JSON.parse(editor.dataset["schema"] ?? "")).toMatchObject({
    type: "array",
    items: { type: "string", minLength: 1 },
  });
  expect(page.query('dl[aria-label="Flag details"]').textContent).toContain(
    "variant flag · json",
  );
  expect(review(page).disabled).toBe(false);
});

test("an invalid value blocks Review with the registry's message", async () => {
  stubApi();
  const page = await mount("/delivery/prod/delivery-enabled-environments");
  const editor = jsonEditor(page);

  await typeInto(editor, '["", "prod"]');
  expect(issueText(page)).toContain("/0");
  expect(issueText(page)).toContain(
    registryMessage("delivery-enabled-environments", '["","prod"]'),
  );
  expect(review(page).disabled).toBe(true);
  expect(editor.getAttribute("aria-invalid")).toBe("true");
  expect(editor.getAttribute("aria-describedby")).toBe(page.query(PROBLEMS).id);

  await typeInto(editor, '["beta",');
  expect(issueText(page)).toContain("Invalid JSON");
  expect(review(page).disabled).toBe(true);

  await typeInto(editor, '["beta"]');
  expect(issueText(page)).toBe("");
  expect(review(page).disabled).toBe(false);

  // Number encodings keep a typed number field in Form mode.
  await navigate("/delivery/prod/delivery-executor-concurrency");
  expect(checkedMode(page)).toBe("Form");
  const count = page.input("main form input");
  expect(count.type).toBe("number");
  expect(count.value).toBe("8");
  await typeInto(count, "100");
  expect(issueText(page)).toContain(
    registryMessage("delivery-executor-concurrency", "100"),
  );
  expect(review(page).disabled).toBe(true);
});

test("the server's 400 issues are shown against the value", async () => {
  const api = stubApi({
    apply: () => ({
      kind: "invalid",
      issues: [
        {
          key: "delivery-enabled-environments",
          path: "/1",
          message: "environment staging is not deployed",
        },
      ],
    }),
  });
  const page = await mount("/delivery/prod/delivery-enabled-environments");
  await typeInto(jsonEditor(page), '[\n  "beta",\n  "staging"\n]');

  await click(review(page));
  const dialog = page.dialog();
  expect(dialog.dataset["open"]).toBe("");
  // The review diffs the decoded values, pretty-printed (diff chunk loads lazily).
  await vi.waitFor(() => {
    expect(dialog.querySelector('[data-side="original"]')?.textContent).toBe(
      '[\n  "beta",\n  "prod"\n]',
    );
  });
  expect(dialog.querySelector('[data-side="modified"]')?.textContent).toBe(
    '[\n  "beta",\n  "staging"\n]',
  );

  await click(buttonIn(dialog, "Save"));
  expect(api.applied).toEqual([
    {
      deployment: "delivery/prod",
      expectedRevision: 12,
      flags: [
        {
          type: "variant",
          key: "delivery-enabled-environments",
          value: '["beta","staging"]',
        },
      ],
    },
  ]);
  expect(issueText(page)).toContain("/1");
  expect(issueText(page)).toContain("environment staging is not deployed");
  expect(page.query('main form [role="alert"]').textContent).toBe(
    "ErrorThe server refused this value: invalid flag values",
  );

  // The refusal describes the submitted draft; editing it clears the issues.
  await typeInto(jsonEditor(page), '["beta"]');
  expect(issueText(page)).toBe("");
});

test("Save writes nothing unless a review is open", async () => {
  const api = stubApi();
  const page = await mount("/delivery/prod/delivery-enabled-environments");
  await typeInto(jsonEditor(page), '[\n  "beta",\n  "staging"\n]');

  // No review is open, so there is no Save button to click.
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(api.applied).toEqual([]);

  await click(review(page));
  await click(buttonIn(page.dialog(), "Save"));
  expect(api.applied).toHaveLength(1);
});

test("switching between Form and JSON keeps one draft, and keeps unparsed text", async () => {
  stubApi();
  const page = await mount("/scout/prod/on_flag");
  expect(checkedMode(page)).toBe("Form");
  const onByDefault = () => page.element('main form [role="switch"]');
  const isOn = () => onByDefault().getAttribute("aria-checked") === "true";
  expect(isOn()).toBe(true);
  await click(onByDefault());
  expect(isOn()).toBe(false);

  await click(modeButton(page, "JSON"));
  expect(JSON.parse(jsonEditor(page).value)).toEqual({
    type: "boolean",
    key: "on_flag",
    default: false,
    rollouts: [],
  });
  // The schema fixes the key and type, so they cannot be edited.
  expect(JSON.parse(jsonEditor(page).dataset["schema"] ?? "")).toMatchObject({
    properties: { type: { const: "boolean" }, key: { const: "on_flag" } },
    additionalProperties: false,
  });

  await typeInto(
    jsonEditor(page),
    JSON.stringify({
      type: "boolean",
      key: "on_flag",
      default: true,
      rollouts: [
        { constraints: [{ property: "user", value: "7" }], result: false },
      ],
    }),
  );
  await click(modeButton(page, "Form"));
  expect(isOn()).toBe(true);
  expect(page.labelled("Property")).toHaveProperty("value", "user");

  // A renamed key is refused; the draft keeps its last good value.
  await click(modeButton(page, "JSON"));
  await typeInto(
    jsonEditor(page),
    JSON.stringify({
      type: "boolean",
      key: "other",
      default: false,
      rollouts: [],
    }),
  );
  expect(issueText(page)).toContain("/key");
  expect(review(page).disabled).toBe(true);

  await typeInto(jsonEditor(page), "{");
  expect(review(page).disabled).toBe(true);
  await click(modeButton(page, "Form"));
  expect(review(page).disabled).toBe(false);
  expect(isOn()).toBe(true);
  await click(modeButton(page, "JSON"));
  expect(jsonEditor(page).value).toBe("{");

  // A form edit rebuilds the JSON text from the draft.
  await click(modeButton(page, "Form"));
  await click(onByDefault());
  await click(modeButton(page, "JSON"));
  expect(JSON.parse(jsonEditor(page).value)).toMatchObject({ default: false });
});

test("an unmanaged variant is shown as plain text with a notice", async () => {
  stubApi();
  const page = await mount("/scout/prod/model");
  expect(page.query('[role="note"]').textContent).toContain(
    "The server rejects writes to unmanaged keys.",
  );
  expect(page.input("main form input").value).toBe("luna");
  await click(modeButton(page, "JSON"));
  expect(jsonEditor(page).value).toBe('"luna"');
  await typeInto(jsonEditor(page), "42");
  expect(issueText(page)).toContain("Expected a JSON string");
});

// ---- Picking enum values and catalog models ----

/** The model picker's "Custom…" option label. */
const CUSTOM = "Custom…";

/** The picker a field names: Base UI's select trigger carries the name. */
function picker(page: Page, name: string): HTMLElement {
  const found = page.container.querySelector<HTMLElement>(
    `button[aria-label="${name}"]`,
  );
  if (found === null) throw new Error(`no picker "${name}"`);
  return found;
}

/** What the picker shows as chosen. */
const shown = (trigger: HTMLElement): string => trigger.textContent;

const optionTexts = (): string[] =>
  pickerOptions().map((option) => option.textContent);

/** The "Custom model id" field, once Custom reveals it. */
function customInput(page: Page): HTMLInputElement | null {
  const label = [...page.container.querySelectorAll("label")].find(
    (candidate) => candidate.textContent === "Custom model id",
  );
  const found = label === undefined ? null : byId(label.htmlFor);
  return found instanceof HTMLInputElement ? found : null;
}
const modelNotice = (page: Page) =>
  page.container.querySelector("[data-model-notice] .ui-banner-text");

test("an enum value is picked from a closed select", async () => {
  stubApi();
  const page = await mount("/storm/prod/storm-forum-season");
  const select = picker(page, "Value");
  expect(shown(select)).toBe("winter");
  expect(select.getAttribute("aria-invalid")).toBeNull();
  await openPicker(select);
  expect(optionTexts()).toEqual([
    "auto",
    "normal",
    "spring",
    "summer",
    "autumn",
    "winter",
    "newyear",
    "valentines",
    "easter",
    "midsummer",
    "harvest",
    "halloween",
    "thanksgiving",
    "christmas",
  ]);
  expect(page.container.querySelector("main form input[type=text]")).toBeNull();

  await choosePicker(select, "summer");
  expect(shown(picker(page, "Value"))).toBe("summer");
  expect(review(page).disabled).toBe(false);
  await click(modeButton(page, "JSON"));
  expect(jsonEditor(page).value).toBe('"summer"');
});

test("a model flag picks a routable catalog model from a grouped select", async () => {
  stubApi();
  const page = await mount("/storm/prod/storm-brain-model");
  const select = picker(page, "Model");
  expect(shown(select)).toBe("GPT-6.1 Sol · gpt-6.1-sol");
  await openPicker(select);
  expect(
    [...document.querySelectorAll('[role="group"]')].map(
      (group) => group.firstElementChild?.textContent,
    ),
  ).toEqual(["Current", "Deprecated", "Other"]);
  const listed = optionTexts();
  expect(listed.join("\n")).not.toContain("text-embedding-3-small");
  expect(listed.join("\n")).not.toContain("kimi-k3.1-pro");
  expect(listed.at(-1)).toBe(CUSTOM);
  expect(customInput(page)).toBeNull();
  expect(modelNotice(page)).toBeNull();

  const claude = listed.find((text) => text.endsWith("· claude-opus-5"));
  if (claude === undefined) throw new Error("no claude-opus-5 option");
  await choosePicker(select, claude);
  expect(shown(picker(page, "Model"))).toBe(claude);
  await click(modeButton(page, "JSON"));
  expect(jsonEditor(page).value).toBe('"claude-opus-5"');
  // JSON mode completes from the same catalog models.
  expect(JSON.parse(jsonEditor(page).dataset["schema"] ?? "")).toMatchObject({
    examples: listed
      .filter((text) => text !== CUSTOM)
      .map((text) => text.split(" · ").at(-1)),
  });
});

test("Custom reveals a model id field and warns about models the catalog lacks", async () => {
  stubApi();
  const page = await mount("/storm/prod/storm-brain-model");
  await choosePicker(picker(page, "Model"), CUSTOM);
  const input = customInput(page);
  if (input === null) throw new Error("Custom did not reveal the id field");
  expect(input.value).toBe("gpt-6.1-sol");
  // Once the list has closed, focus moves on to the id field.
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(input);
  });
  expect(modelNotice(page)).toBeNull();

  await typeInto(input, "gpt-7-preview-local");
  expect(shown(picker(page, "Model"))).toBe(CUSTOM);
  const notice = modelNotice(page);
  expect(notice?.textContent).toBe(
    "Not in the shared model catalog — consumers reject unknown models (storm-brain fails at startup). Add it to @shepherdjerred/llm-models first.",
  );
  expect(input.getAttribute("aria-describedby")).toContain(
    notice?.closest("[data-model-notice]")?.id,
  );
  // The registry accepts any model id; the notice warns, it does not block.
  expect(review(page).disabled).toBe(false);

  // Typing a listed id keeps the field rather than swapping it for the select.
  await typeInto(input, "gpt-6-luna");
  expect(customInput(page)).toBe(input);
  expect(modelNotice(page)).toBeNull();

  await typeInto(input, "");
  expect(review(page).disabled).toBe(true);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.getAttribute("aria-describedby")).toContain(
    page.query(PROBLEMS).id,
  );

  await openPicker(picker(page, "Model"));
  const solid = optionTexts().find((text) => text.endsWith("· gpt-6-sol"));
  if (solid === undefined) throw new Error("no gpt-6-sol option");
  await choosePicker(picker(page, "Model"), solid);
  expect(customInput(page)).toBeNull();
  expect(shown(picker(page, "Model"))).toBe(solid);
});

test("a stored model outside the catalog opens on Custom with a notice", async () => {
  stubApi();
  const page = await mount("/scout/beta/scout-explore-model");
  expect(shown(picker(page, "Model"))).toBe(CUSTOM);
  expect(customInput(page)?.value).toBe("my-local-model");
  expect(modelNotice(page)?.textContent).toContain(
    "Not in the shared model catalog",
  );
});

test("a deprecated catalog model is selected with a deprecation notice", async () => {
  stubApi();
  const page = await mount("/scout/beta/scout-report-ai-model");
  expect(shown(picker(page, "Model"))).toContain("gpt-5.5");
  expect(picker(page, "Model").getAttribute("aria-describedby")).toBe(
    page.query("[data-model-notice]").id,
  );
  expect(customInput(page)).toBeNull();
  expect(modelNotice(page)?.textContent).toMatch(/^Deprecated in the catalog/u);
});

test("renders Option A shell and ⌘K palette with 0 axe violations across themes and viewports", async () => {
  stubApi();
  await mount("/scout/prod");
  await assertOptionAShellResponsiveAndAccessible({
    pinnedRailLabel: "Flags",
    paletteQuery: "scout",
  });
  await setViewport();
  delete document.documentElement.dataset["theme"];
}, 20_000);
