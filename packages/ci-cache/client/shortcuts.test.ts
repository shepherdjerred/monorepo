import { describe, expect, test, vi } from "vitest";
import { DEMO_SUMMARY } from "./fixture.ts";
import {
  CI_CACHE_ORIGIN,
  cliBlobCommand,
  cliLogsCommand,
  cliMetricsCommand,
  cliSummaryCommand,
  cliTurboDryCommand,
  dedupeEntries,
  entryKey,
  namespaceFilterFor,
  pageDocumentTitle,
} from "./helpers.ts";
import { buildCachePaletteSections } from "./palette.ts";
import { cacheSearchFor, validateCacheSearch } from "./search.ts";
import { NAMESPACE_OPTIONS } from "./shell.tsx";
import { buildCacheShortcutRegistry } from "./shortcuts.ts";

function fakeKeyEvent(
  key: string,
): Parameters<
  ReturnType<typeof buildCacheShortcutRegistry>["handleKeyDown"]
>[0] {
  return {
    key,
    code: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
  };
}

describe("ci-cache helpers", () => {
  test("formats Page · App document titles and maps namespaces to sidebar scopes", () => {
    expect(pageDocumentTitle("overview")).toBe("Overview · CI cache");
    expect(pageDocumentTitle("turbo-pr")).toBe("Turbo (PR) · CI cache");
    expect(namespaceFilterFor("turbo:monorepo")).toBe("turbo-main");
    expect(namespaceFilterFor("turbo:monorepo-pull-request")).toBe("turbo-pr");
    expect(namespaceFilterFor("gradle:main")).toBe("gradle");
    expect(namespaceFilterFor("sccache:trusted")).toBe("sccache-main");
    expect(namespaceFilterFor("sccache:pr")).toBe("sccache-pr");
    expect(namespaceFilterFor("unknown:ns")).toBe("overview");
  });

  test("deduplicates largest and recent entries without duplicating composite keys", () => {
    const combined = dedupeEntries(
      DEMO_SUMMARY.largestEntries,
      DEMO_SUMMARY.recentEntries,
    );
    expect(combined).toHaveLength(5);
    expect(new Set(combined.map((item) => entryKey(item))).size).toBe(5);
  });

  test("builds safe read-only CLI inspection commands", () => {
    expect(cliSummaryCommand()).toContain(`${CI_CACHE_ORIGIN}/api/summary`);
    expect(cliSummaryCommand("turbo:monorepo")).toContain("'turbo:monorepo'");
    expect(
      cliBlobCommand({ namespace: "turbo:monorepo", key: "k'1" }),
    ).toContain(String.raw`'k'\''1'`);
    expect(cliMetricsCommand()).toContain(`${CI_CACHE_ORIGIN}/metrics`);
    expect(cliLogsCommand()).toBe(
      "kubectl -n ci-cache logs deploy/ci-cache --tail=100",
    );
    expect(cliTurboDryCommand()).toBe("toolkit turbo run build --dry=json");
  });

  test("validates and serializes tab search param cleanly", () => {
    expect(validateCacheSearch({ tab: "recent", ns: "gradle" })).toEqual({
      tab: "recent",
      ns: "gradle",
    });
    expect(validateCacheSearch({ tab: "bogus" })).toEqual({});
    expect(
      cacheSearchFor({
        selected: "overview",
        query: "",
        tab: "largest",
        fixture: undefined,
      }),
    ).toEqual({});
    expect(
      cacheSearchFor({
        selected: "overview",
        query: "",
        tab: "recent",
        fixture: undefined,
      }),
    ).toEqual({ tab: "recent" });
  });
});

describe("buildCacheShortcutRegistry", () => {
  test("dispatches navigation, scope, copy, clear, and help shortcuts", () => {
    const onSelectNamespace = vi.fn();
    const onToggleTab = vi.fn();
    const onRefresh = vi.fn();
    const onCopyCurrentKey = vi.fn();
    const onClearQuery = vi.fn();
    const onToggleShortcuts = vi.fn();
    let blocked = false;
    let hasQuery = true;
    let hasCurrentEntry = true;

    const registry = buildCacheShortcutRegistry(() => ({
      blocked,
      hasQuery,
      hasCurrentEntry,
      searchInputRef: { current: null },
      onSelectNamespace,
      onToggleTab,
      onRefresh,
      onCopyCurrentKey,
      onClearQuery,
      onToggleShortcuts,
    }));

    expect(registry.handleKeyDown(fakeKeyEvent("r"))).toBe(true);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    expect(registry.handleKeyDown(fakeKeyEvent("t"))).toBe(true);
    expect(onToggleTab).toHaveBeenCalledTimes(1);

    expect(registry.handleKeyDown(fakeKeyEvent("4"))).toBe(true);
    expect(onSelectNamespace).toHaveBeenCalledWith("gradle");

    expect(registry.handleKeyDown(fakeKeyEvent("y"))).toBe(true);
    expect(onCopyCurrentKey).toHaveBeenCalledTimes(1);

    expect(registry.handleKeyDown(fakeKeyEvent("Escape"))).toBe(true);
    expect(onClearQuery).toHaveBeenCalledTimes(1);

    expect(registry.handleKeyDown(fakeKeyEvent("?"))).toBe(true);
    expect(onToggleShortcuts).toHaveBeenCalledTimes(1);

    hasQuery = false;
    hasCurrentEntry = false;
    expect(registry.handleKeyDown(fakeKeyEvent("Escape"))).toBe(false);
    expect(registry.handleKeyDown(fakeKeyEvent("y"))).toBe(false);

    blocked = true;
    expect(registry.handleKeyDown(fakeKeyEvent("r"))).toBe(false);
  });
});

describe("buildCachePaletteSections", () => {
  test("includes Namespaces, Actions, and loaded Indexed blobs", () => {
    const onSelectNamespace = vi.fn();
    const onInspectEntry = vi.fn();
    const onRefresh = vi.fn();
    const onToggleTab = vi.fn();

    const sections = buildCachePaletteSections({
      namespaceOptions: NAMESPACE_OPTIONS,
      entries: DEMO_SUMMARY.largestEntries,
      onSelectNamespace,
      onInspectEntry,
      onRefresh,
      onToggleTab,
    });
    expect(Array.isArray(sections)).toBe(true);
    if (!Array.isArray(sections)) {
      return;
    }

    expect(sections.map((section) => section.heading)).toEqual([
      "Namespaces",
      "Actions",
      "Indexed blobs",
    ]);
    const blobs = sections[2]?.items ?? [];
    expect(blobs).toHaveLength(DEMO_SUMMARY.largestEntries.length);
    blobs[0]?.run?.(undefined);
    expect(onInspectEntry).toHaveBeenCalledWith(DEMO_SUMMARY.largestEntries[0]);
  });
});
