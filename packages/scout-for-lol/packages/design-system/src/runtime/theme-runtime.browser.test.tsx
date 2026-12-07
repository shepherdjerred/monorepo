import { composeStories } from "@storybook/react-vite";
import { afterEach, expect, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import preview from "#storybook/preview.tsx";
import * as buttonStories from "#src/components/button.stories.tsx";
import * as switchStories from "#src/components/forms/switch.stories.tsx";
import * as dialogStories from "#src/components/overlays/dialog.stories.tsx";
import * as tabsStories from "#src/components/tabs.stories.tsx";
import { SCOUT_THEME_STORAGE_KEY } from "./theme.ts";
import * as themeMenuStories from "./theme-menu.stories.tsx";

const themeMenu = composeStories(themeMenuStories, preview);
const themeMenuSystem = composeStories(themeMenuStories, {
  ...preview,
  initialGlobals: { ...preview.initialGlobals, mode: "system" },
});
const dialog = composeStories(dialogStories, preview);
const button = composeStories(buttonStories, preview);
const switchStory = composeStories(switchStories, preview);
const tabs = composeStories(tabsStories, preview);

afterEach(async () => {
  await cleanup();
  await cdp().send("Emulation.setEmulatedMedia", { features: [] });
});

test("theme changes synchronize from storage events", async () => {
  await render(<themeMenu.Default />);
  await expect
    .poll(() => document.documentElement.dataset["scoutSkin"])
    .toBe("modern");

  const nextValue = JSON.stringify({
    version: 1,
    skin: "classic",
    mode: "dark",
  });
  globalThis.dispatchEvent(
    new StorageEvent("storage", {
      key: SCOUT_THEME_STORAGE_KEY,
      newValue: nextValue,
    }),
  );

  await expect
    .poll(() => document.documentElement.dataset["scoutSkin"])
    .toBe("classic");
});

test("system mode reacts to system appearance and theme attributes exist", async () => {
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await render(<themeMenuSystem.Default />);

  await expect
    .poll(() => document.documentElement.dataset["scoutMode"])
    .toBe("dark");
  expect(document.documentElement.dataset["theme"]).toBe("dark");
  expect(document.documentElement.classList.contains("dark")).toBe(true);

  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await expect
    .poll(() => document.documentElement.dataset["scoutMode"])
    .toBe("light");
});

test("theme menu is operable by keyboard", async () => {
  await render(<themeMenu.Default />);
  const menuButton = page.getByRole("button", { name: "Choose Scout theme" });
  const buttonElement = menuButton.element();
  if (buttonElement instanceof HTMLElement) {
    buttonElement.focus();
  }
  await userEvent.keyboard("{Enter}");
  const classic = page.getByRole("button", { name: "Classic" });
  await expect.element(classic).toBeVisible();
  const classicElement = classic.element();
  if (classicElement instanceof HTMLElement) {
    classicElement.focus();
  }
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => document.documentElement.dataset["scoutSkin"])
    .toBe("classic");
});

test("dialog traps focus and restores it to the trigger", async () => {
  await render(<dialog.CreateReport />);
  const trigger = page.getByRole("button", { name: "Create report" });
  const triggerElement = trigger.element();
  if (triggerElement instanceof HTMLElement) {
    triggerElement.focus();
  }
  await userEvent.keyboard("{Enter}");

  const dialogLayer = page.getByRole("dialog");
  await expect.element(dialogLayer).toBeVisible();
  await userEvent.tab();
  expect(dialogLayer.element().querySelectorAll(":focus").length).toBe(1);

  await userEvent.keyboard("{Escape}");
  await expect.element(dialogLayer).not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
});

test("disabled button reports its accessible state", async () => {
  await render(<button.Disabled />);
  await expect
    .element(page.getByRole("button", { name: "Disabled" }))
    .toBeDisabled();
});

test("switch toggles and reports checked state", async () => {
  await render(<switchStory.Default />);
  const publish = page.getByRole("switch", { name: "Publish automatically" });
  await userEvent.click(publish);
  await expect.element(publish).toBeChecked();
});

test("tabs reveal their associated panel", async () => {
  await render(<tabs.Default />);
  const details = page.getByRole("tab", { name: "Details" });
  await userEvent.click(details);
  await expect.element(details).toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByRole("tabpanel")).toBeVisible();
});
