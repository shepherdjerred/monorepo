import { describe, expect, test, vi } from "vitest";
import type { ShortcutEvent } from "@shepherdjerred/console-ui";
import type { LinkItem } from "#shared/contract.ts";
import { buildGolinkShortcutRegistry } from "./shortcuts-hook.ts";

type TestActions = Parameters<
  typeof buildGolinkShortcutRegistry
>[0] extends () => infer T
  ? T
  : never;

function keyEvent(key: string): ShortcutEvent {
  return {
    key,
    code: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: key === "?",
    target: null,
    defaultPrevented: false,
    preventDefault: vi.fn(),
  };
}

const MANUAL_LINK: LinkItem = {
  short: "docs",
  targetUrl: "https://docs.example.com/",
  kind: "manual",
};

const DYNAMIC_LINK: LinkItem = {
  short: "argocd",
  targetUrl: "https://argocd.tailnet.example/",
  kind: "ingress",
};

function makeActions(overrides: Partial<TestActions> = {}): TestActions {
  return {
    writesEnabled: true,
    currentRow: MANUAL_LINK,
    blocked: false,
    searchInputRef: { current: null },
    onNewLink: vi.fn(),
    onEdit: vi.fn(),
    onOverride: vi.fn(),
    onCopyShortlink: vi.fn(),
    onToggleShortcuts: vi.fn(),
    ...overrides,
  };
}

describe("buildGolinkShortcutRegistry", () => {
  test("triggers c, e, y, and ? shortcuts when unblocked", () => {
    const actions = makeActions();
    const registry = buildGolinkShortcutRegistry(() => actions);

    expect(registry.handleKeyDown(keyEvent("c"))).toBe(true);
    expect(actions.onNewLink).toHaveBeenCalledTimes(1);

    expect(registry.handleKeyDown(keyEvent("e"))).toBe(true);
    expect(actions.onEdit).toHaveBeenCalledWith(MANUAL_LINK);

    expect(registry.handleKeyDown(keyEvent("y"))).toBe(true);
    expect(actions.onCopyShortlink).toHaveBeenCalledWith(MANUAL_LINK);

    expect(registry.handleKeyDown(keyEvent("?"))).toBe(true);
    expect(actions.onToggleShortcuts).toHaveBeenCalledTimes(1);
  });

  test("triggers override on e for dynamic links and respects read-only mode", () => {
    const dynamicActions = makeActions({ currentRow: DYNAMIC_LINK });
    const dynamicRegistry = buildGolinkShortcutRegistry(() => dynamicActions);
    expect(dynamicRegistry.handleKeyDown(keyEvent("e"))).toBe(true);
    expect(dynamicActions.onOverride).toHaveBeenCalledWith(DYNAMIC_LINK);

    const readOnlyActions = makeActions({ writesEnabled: false });
    const readOnlyRegistry = buildGolinkShortcutRegistry(() => readOnlyActions);
    expect(readOnlyRegistry.handleKeyDown(keyEvent("c"))).toBe(false);
    expect(readOnlyRegistry.handleKeyDown(keyEvent("e"))).toBe(false);
    expect(readOnlyRegistry.handleKeyDown(keyEvent("y"))).toBe(true);
  });

  test("groups shortcuts for ShortcutSheet", () => {
    const registry = buildGolinkShortcutRegistry(() => makeActions());
    expect(registry.sheet().map((group) => group.group)).toEqual([
      "Links",
      "Navigation",
      "Help",
    ]);
  });
});
