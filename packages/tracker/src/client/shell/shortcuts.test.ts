import { describe, expect, test } from "vitest";
import { Circle } from "lucide-react";
import { createShortcutRegistry } from "@shepherdjerred/console-ui";
import { createRecentIssues } from "./recent-issues.ts";
import { ownsKeys, shortcutEntries, shortcuts } from "./shortcuts.ts";
import { matchesEntry, namesCommand, rankEntries } from "./palette-rank.ts";
import type { PaletteEntry } from "./palette-steps.tsx";

/** Tracker's shortcuts in a registry of their own, recording what runs. */
function keyboard() {
  const registry = createShortcutRegistry({
    target: null,
    isBlocked: () => false,
    ownsKeys,
    apple: true,
  });
  const ran: string[] = [];
  registry.register(
    shortcutEntries((action) => {
      ran.push(action);
      return true;
    }),
  );
  return (key: string, modifiers: Partial<KeyboardEvent> = {}) => {
    const before = ran.length;
    registry.handleKeyDown({
      key,
      code: modifiers.code ?? "",
      metaKey: modifiers.metaKey ?? false,
      ctrlKey: modifiers.ctrlKey ?? false,
      altKey: modifiers.altKey ?? false,
      shiftKey: modifiers.shiftKey ?? false,
      target: null,
      defaultPrevented: false,
      preventDefault: () => {
        // The registry takes the key; nothing to stop in a test.
      },
    });
    return ran.slice(before);
  };
}

describe("shortcut registry", () => {
  test("no two shortcuts share a binding or an action", () => {
    // The registry refuses a second shortcut on one binding.
    expect(() => keyboard()).not.toThrow();
    const actions = shortcuts.map(({ action }) => action);
    expect(new Set(actions).size).toBe(actions.length);
  });

  test("a key that starts a sequence is never also a shortcut of its own", () => {
    const starts = shortcuts.flatMap(({ binding }) =>
      /\s/u.test(binding) ? [binding.split(" ")[0] ?? ""] : [],
    );
    for (const start of starts) {
      expect(keyboard()(start)).toEqual([]);
    }
  });

  test("plain keys, Shift keys and sequences resolve to their actions", () => {
    const press = keyboard();
    expect(press("x")).toEqual(["x"]);
    expect(press("J", { shiftKey: true })).toEqual(["J"]);
    expect(press("C", { shiftKey: true })).toEqual(["C"]);
    expect(press("g")).toEqual([]);
    expect(press("i")).toEqual(["gi"]);
    expect(press("i")).toEqual(["i"]);
  });

  test("only the registered chords are taken from the browser", () => {
    const press = keyboard();
    const mod = { metaKey: true };
    expect(press("k", { ...mod, code: "KeyK" })).toEqual(["palette"]);
    expect(press(".", { ...mod, code: "Period" })).toEqual(["copyId"]);
    expect(press("<", { ...mod, shiftKey: true, code: "Comma" })).toEqual([
      "copyLink",
    ]);
    expect(press("a", { ctrlKey: true, code: "KeyA" })).toEqual(["selectAll"]);
    // Copy, paste, browser back and Alt chords stay with the browser.
    for (const [key = "", code = ""] of [
      ["c", "KeyC"],
      ["v", "KeyV"],
      ["[", "BracketLeft"],
      [",", "Comma"],
    ]) {
      expect(press(key, { ...mod, code })).toEqual([]);
    }
    expect(press("c", { altKey: true, code: "KeyC" })).toEqual([]);
  });

  test("editor chords are listed for the help sheet but left to their dialog", () => {
    const local = shortcuts.filter((shortcut) => shortcut.local === true);
    expect(local.map(({ binding }) => binding)).toEqual([
      "Mod+Enter",
      "Mod+Shift+Enter",
    ]);
  });
});

describe("recent issues", () => {
  test("the palette keeps the last eight issues opened, newest first", () => {
    const values = new Map<string, string>();
    const recent = createRecentIssues(() => ({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
    }));
    for (let number = 1; number <= 10; number += 1) {
      recent.remember({ identifier: `AI-${String(number)}`, title: "t" });
    }
    recent.remember({ identifier: "AI-5", title: "reopened" });
    const listed = recent.read();
    expect(listed).toHaveLength(8);
    expect(listed[0]).toEqual({ identifier: "AI-5", title: "reopened" });
    expect(listed.map(({ identifier }) => identifier)).not.toContain("AI-1");
  });
});

const entry = (label: string, section = "Commands"): PaletteEntry => ({
  id: label,
  label,
  icon: Circle,
  section,
});

describe("palette ranking", () => {
  const setParent = entry("Set parent…", "AI-1");
  const dueDate = entry("Set due date…", "AI-1");
  const view = entry("Go to view Urgent bugs", "Views");
  const theme = entry("Change theme…");

  test("a query that starts the label or one of its words names the command", () => {
    expect(namesCommand(setParent, "Set parent")).toBe(true);
    expect(namesCommand(setParent, "set p")).toBe(true);
    expect(namesCommand(setParent, "PARENT")).toBe(true);
    expect(namesCommand(dueDate, "due da")).toBe(true);
    expect(namesCommand(view, "urgent")).toBe(true);
    expect(namesCommand(view, "urgent bugs")).toBe(true);
    // Inside a word, or empty, is only a weak match.
    expect(namesCommand(setParent, "arent")).toBe(false);
    expect(matchesEntry(setParent, "arent")).toBe(true);
    expect(namesCommand(setParent, "  ")).toBe(false);
  });

  test("named commands lead, ahead of issue results; weak matches follow them", () => {
    const { leading, trailing } = rankEntries(
      [theme, dueDate, setParent, view],
      "parent",
    );
    expect(leading).toEqual([setParent]);
    expect(trailing).toEqual([theme, dueDate, view]);
    expect(rankEntries([theme, setParent], "").leading).toEqual([]);
  });
});
