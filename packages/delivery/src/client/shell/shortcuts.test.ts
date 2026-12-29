import {
  createShortcutRegistry,
  type ShortcutEvent,
} from "@shepherdjerred/console-ui";
import { LayoutGridIcon } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import {
  buildDeliveryPaletteSections,
  registerDeliveryShortcuts,
} from "./shortcuts.ts";

function keyEvent(key: string): ShortcutEvent {
  return {
    key,
    code: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: key === "?",
    target: null,
    defaultPrevented: false,
    preventDefault: vi.fn(),
  };
}

describe("registerDeliveryShortcuts", () => {
  it("handles g o, g p, g d, g a navigation chords, / filter focus, and ? help", () => {
    const registry = createShortcutRegistry({
      target: null,
      groups: ["Navigation", "General"],
      isBlocked: () => false,
      ownsKeys: () => false,
    });
    const navigate = vi.fn();
    const openShortcuts = vi.fn();
    const focusFilter = vi.fn(() => true);

    const dispose = registerDeliveryShortcuts(registry, {
      navigate,
      openShortcuts,
      focusFilter,
    });

    registry.handleKeyDown(keyEvent("g"));
    expect(registry.handleKeyDown(keyEvent("o"))).toBe(true);
    expect(navigate).toHaveBeenLastCalledWith("/");

    registry.handleKeyDown(keyEvent("g"));
    expect(registry.handleKeyDown(keyEvent("p"))).toBe(true);
    expect(navigate).toHaveBeenLastCalledWith("/pipelines");

    registry.handleKeyDown(keyEvent("g"));
    expect(registry.handleKeyDown(keyEvent("d"))).toBe(true);
    expect(navigate).toHaveBeenLastCalledWith("/deployments");

    registry.handleKeyDown(keyEvent("g"));
    expect(registry.handleKeyDown(keyEvent("a"))).toBe(true);
    expect(navigate).toHaveBeenLastCalledWith("/approvals");

    expect(registry.handleKeyDown(keyEvent("/"))).toBe(true);
    expect(focusFilter).toHaveBeenCalledTimes(1);

    expect(registry.handleKeyDown(keyEvent("?"))).toBe(true);
    expect(openShortcuts).toHaveBeenCalledTimes(1);

    const sheet = registry.sheet();
    expect(sheet.map((g) => g.group)).toEqual(["Navigation", "General"]);
    expect(sheet[0]?.shortcuts.map((s) => s.keys)).toEqual([
      "g o",
      "g p",
      "g d",
      "g a",
    ]);

    dispose();
  });
});

describe("buildDeliveryPaletteSections", () => {
  const navGroups = [
    {
      label: "Overview & source",
      items: [{ to: "/", label: "Overview", icon: LayoutGridIcon }],
    },
  ];

  it("omits the services section when no services are loaded", () => {
    const sections = buildDeliveryPaletteSections(navGroups, [], vi.fn());
    expect(sections.map((s) => s.heading)).toEqual(["Overview & source"]);
  });

  it("includes loaded pipelines/services in a local search section and navigates on run", () => {
    const onNavigate = vi.fn();
    const sections = buildDeliveryPaletteSections(
      navGroups,
      [
        {
          id: "scout-for-lol",
          title: "Scout for LoL",
          environments: [{ id: "scout-for-lol/prod", name: "prod" }],
        },
      ],
      onNavigate,
    );

    expect(sections.map((s) => s.heading)).toEqual([
      "Overview & source",
      "Pipelines & services",
    ]);
    const serviceItem = sections[1]?.items[0];
    expect(serviceItem?.label).toBe("Scout for LoL");
    expect(serviceItem?.detail).toBe("scout-for-lol");
    expect(serviceItem?.href).toBe("/pipelines/scout-for-lol");
    serviceItem?.run?.(undefined);
    expect(onNavigate).toHaveBeenCalledWith("/pipelines/scout-for-lol");
  });
});
