import { createShortcutRegistry } from "@shepherdjerred/console-ui";
import { describe, expect, it, vi } from "vitest";
import {
  incidentCliCommand,
  resolveContextMenuRowKey,
} from "#client/incident-table.tsx";
import {
  clearSessionDraft,
  draftKeyFor,
  focusUpdateComposer,
  readSessionDraft,
  registerDetailShortcuts,
  registerListShortcuts,
  UPDATE_COMPOSER_SELECTOR,
  writeSessionDraft,
  type DraftStorage,
} from "#client/war-room.tsx";

function keyEvent(
  key: string,
  extra: Partial<{
    readonly target: EventTarget | null;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
  }> = {},
) {
  const preventDefault = vi.fn();
  return {
    key,
    code: "",
    ctrlKey: extra.ctrlKey ?? false,
    metaKey: extra.metaKey ?? false,
    shiftKey: extra.shiftKey ?? false,
    altKey: extra.altKey ?? false,
    target: extra.target ?? null,
    defaultPrevented: false,
    preventDefault,
  };
}

function memoryStorage(): DraftStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("incidents war-room shortcuts", () => {
  it("registers list shortcuts (c, j, k, Enter, ?) and cleans up on dispose", () => {
    const registry = createShortcutRegistry({
      target: null,
      groups: ["War room", "Navigation", "General"],
      isBlocked: () => false,
    });
    const onDeclare = vi.fn();
    const openShortcuts = vi.fn();
    const dispose = registerListShortcuts(registry, {
      onDeclare,
      openShortcuts,
    });

    expect(
      registry
        .sheet()
        .flatMap((group) =>
          group.shortcuts.map((s) => `${group.group}:${s.keys}`),
        ),
    ).toEqual([
      "War room:c",
      "Navigation:j",
      "Navigation:k",
      "Navigation:Enter",
      "General:?",
    ]);

    expect(registry.handleKeyDown(keyEvent("c"))).toBe(true);
    expect(onDeclare).toHaveBeenCalledTimes(1);

    expect(registry.handleKeyDown(keyEvent("?", { shiftKey: true }))).toBe(
      true,
    );
    expect(openShortcuts).toHaveBeenCalledTimes(1);

    dispose();
    expect(registry.sheet()).toEqual([]);
    expect(registry.handleKeyDown(keyEvent("c"))).toBe(false);
  });

  it("registers detail shortcuts (c, u, Mod+Enter, ?) and fires u to focus the update composer", () => {
    const registry = createShortcutRegistry({
      target: null,
      groups: ["War room", "Navigation", "General"],
      isBlocked: () => false,
    });
    const onDeclare = vi.fn();
    const openShortcuts = vi.fn();
    const onFocusUpdate = vi.fn(() => true);
    const dispose = registerDetailShortcuts(registry, {
      onDeclare,
      openShortcuts,
      onFocusUpdate,
    });

    expect(
      registry
        .sheet()
        .flatMap((group) =>
          group.shortcuts.map((s) => `${group.group}:${s.keys}`),
        ),
    ).toEqual(["War room:c", "War room:u", "War room:Mod+Enter", "General:?"]);

    expect(registry.handleKeyDown(keyEvent("u"))).toBe(true);
    expect(onFocusUpdate).toHaveBeenCalledTimes(1);

    dispose();
  });

  it("focuses and scrolls the update composer when present", () => {
    const focus = vi.fn();
    const scrollIntoView = vi.fn();
    const fakeRoot = {
      querySelector: vi.fn((selector: string) =>
        selector === UPDATE_COMPOSER_SELECTOR
          ? { focus, scrollIntoView }
          : null,
      ),
    };

    expect(focusUpdateComposer(fakeRoot)).toBe(true);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });

    const emptyRoot = {
      querySelector: () => null,
    };
    expect(focusUpdateComposer(emptyRoot)).toBe(false);
  });
});

describe("update composer sessionStorage drafts", () => {
  it("persists, reads, updates, and clears drafts per incident", () => {
    const storage = memoryStorage();
    const key = draftKeyFor("INC-42");

    expect(readSessionDraft(key, storage)).toBe("");

    writeSessionDraft(key, "Mitigation rolling out", storage);
    expect(readSessionDraft(key, storage)).toBe("Mitigation rolling out");
    expect(storage.map.get(key)).toBe("Mitigation rolling out");

    writeSessionDraft(key, "", storage);
    expect(storage.map.has(key)).toBe(false);
    expect(readSessionDraft(key, storage)).toBe("");

    writeSessionDraft(key, "Restarting worker", storage);
    clearSessionDraft(key, storage);
    expect(storage.map.has(key)).toBe(false);
  });

  it("fails gracefully when storage throws or is unavailable", () => {
    const broken: DraftStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readSessionDraft("k", broken)).toBe("");
    expect(readSessionDraft("k", null)).toBe("");
    expect(() => {
      writeSessionDraft("k", "draft", broken);
      clearSessionDraft("k", broken);
    }).not.toThrow();
  });
});

describe("row context menu helpers", () => {
  it("formats the toolkit incident show CLI command", () => {
    expect(incidentCliCommand("INC-7")).toBe("toolkit incident show INC-7");
  });

  it("prefers the clicked row target and falls back to the keyboard-navigated current row", () => {
    const clicked = { dataset: { key: "INC-4" } };
    const current = { dataset: { key: "INC-9" } };
    const container = {
      querySelector: (selector: string) =>
        selector === "tr[data-current][data-key]" ? current : null,
    };

    expect(resolveContextMenuRowKey(clicked, container)).toBe("INC-4");
    expect(resolveContextMenuRowKey(null, container)).toBe("INC-9");
    expect(resolveContextMenuRowKey({ dataset: {} }, container)).toBe("INC-9");
    expect(resolveContextMenuRowKey(null, null)).toBeNull();
  });
});
