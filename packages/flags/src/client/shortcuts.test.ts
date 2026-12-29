import { expect, test } from "vitest";
import type { ShortcutEvent } from "@shepherdjerred/console-ui";
import { flagsShortcuts } from "./shortcuts.ts";
import { FlagsPolish } from "./polish.tsx";

const { create: createFlagsShortcutController, stepFlagKey } = flagsShortcuts;
const { flagGetCommand } = FlagsPolish;

function keyEvent(
  key: string,
  overrides: Partial<ShortcutEvent> = {},
): ShortcutEvent & { readonly prevented: () => boolean } {
  let prevented = false;
  return {
    key,
    code: /^[a-z]$/iu.test(key) ? `Key${key.toUpperCase()}` : "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    defaultPrevented: false,
    preventDefault: () => {
      prevented = true;
    },
    prevented: () => prevented,
    ...overrides,
  };
}

test("stepFlagKey steps forward and backward and clamps at boundaries", () => {
  const flags = [{ key: "alpha" }, { key: "beta" }, { key: "gamma" }];
  expect(stepFlagKey([], undefined, 1)).toBeUndefined();
  expect(stepFlagKey(flags, undefined, 1)).toBe("alpha");
  expect(stepFlagKey(flags, undefined, -1)).toBe("gamma");
  expect(stepFlagKey(flags, "alpha", 1)).toBe("beta");
  expect(stepFlagKey(flags, "beta", 1)).toBe("gamma");
  expect(stepFlagKey(flags, "gamma", 1)).toBeUndefined();
  expect(stepFlagKey(flags, "gamma", -1)).toBe("beta");
  expect(stepFlagKey(flags, "alpha", -1)).toBeUndefined();
  expect(stepFlagKey(flags, "missing", 1)).toBe("alpha");
  expect(stepFlagKey(flags, "missing", -1)).toBe("gamma");
});

test("j and k run only when the deployment scope is active", () => {
  const steps: number[] = [];
  const controller = createFlagsShortcutController({
    target: null,
    isDialogOpen: () => false,
    focusFilter: () => false,
  });
  controller.setStepHandler((delta) => {
    steps.push(delta);
    return true;
  });

  // Scope inactive: keys are ignored.
  const ignored = keyEvent("j");
  expect(controller.registry.handleKeyDown(ignored)).toBe(false);
  expect(steps).toEqual([]);

  const release = controller.registry.activateScope("deployment");
  const down = keyEvent("j");
  const up = keyEvent("k");
  expect(controller.registry.handleKeyDown(down)).toBe(true);
  expect(controller.registry.handleKeyDown(up)).toBe(true);
  expect(down.prevented()).toBe(true);
  expect(up.prevented()).toBe(true);
  expect(steps).toEqual([1, -1]);

  release();
  expect(controller.registry.handleKeyDown(keyEvent("j"))).toBe(false);
  expect(steps).toEqual([1, -1]);
});

test("/ focuses the active filter input and ? toggles the shortcut sheet", () => {
  let focused = 0;
  let sheetChanges = 0;
  const controller = createFlagsShortcutController({
    target: null,
    isDialogOpen: () => false,
    focusFilter: () => {
      focused += 1;
      return true;
    },
  });
  const unsubscribe = controller.subscribeSheet(() => {
    sheetChanges += 1;
  });

  const slash = keyEvent("/");
  expect(controller.registry.handleKeyDown(slash)).toBe(true);
  expect(slash.prevented()).toBe(true);
  expect(focused).toBe(1);

  expect(controller.isSheetOpen()).toBe(false);
  const help = keyEvent("?");
  expect(controller.registry.handleKeyDown(help)).toBe(true);
  expect(controller.isSheetOpen()).toBe(true);
  expect(sheetChanges).toBe(1);

  controller.setSheetOpen(false);
  expect(controller.isSheetOpen()).toBe(false);
  expect(sheetChanges).toBe(2);
  unsubscribe();
});

test("Mod+S triggers save review in editor scope unless a dialog is open", () => {
  let reviews = 0;
  let dialogOpen = false;
  const controller = createFlagsShortcutController({
    target: null,
    isDialogOpen: () => dialogOpen,
    focusFilter: () => false,
  });
  controller.setSaveReviewHandler(() => {
    reviews += 1;
    return true;
  });

  // Outside editor scope: ignored.
  expect(
    controller.registry.handleKeyDown(keyEvent("s", { ctrlKey: true })),
  ).toBe(false);

  const release = controller.registry.activateScope("editor");
  const saveEvent = keyEvent("s", { ctrlKey: true });
  expect(controller.registry.handleKeyDown(saveEvent)).toBe(true);
  expect(saveEvent.prevented()).toBe(true);
  expect(reviews).toBe(1);

  // When a dialog is already open, Mod+S does not fire behind it.
  dialogOpen = true;
  expect(
    controller.registry.handleKeyDown(keyEvent("s", { metaKey: true })),
  ).toBe(false);
  expect(reviews).toBe(1);

  release();
});

test("sheet groups reflect active scopes in order", () => {
  const controller = createFlagsShortcutController({
    target: null,
    isDialogOpen: () => false,
    focusFilter: () => false,
  });
  expect(controller.registry.sheet().map((group) => group.group)).toEqual([
    "Global",
  ]);
  const releaseDeployment = controller.registry.activateScope("deployment");
  const releaseEditor = controller.registry.activateScope("editor");
  expect(controller.registry.sheet().map((group) => group.group)).toEqual([
    "Deployment",
    "Editor",
    "Global",
  ]);
  releaseEditor();
  releaseDeployment();
});

test("flagGetCommand formats toolkit flags get command", () => {
  expect(flagGetCommand("scout/prod", "dares_enabled")).toBe(
    "toolkit flags get scout/prod dares_enabled --json",
  );
});
