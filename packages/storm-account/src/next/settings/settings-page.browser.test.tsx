import { beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { failOnConsoleErrors } from "@shepherdjerred/storm-theme/testing/console-errors";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import {
  Refusal,
  openPage,
  sampleSettings,
} from "#account/next/testing/open-page.tsx";

const PHONE: [number, number] = [390, 844];
const DESKTOP: [number, number] = [1440, 900];
const PVP = "towns.pvp";

const heading = (name: string, level = 2) =>
  page.getByRole("heading", { level, name, exact: true });
const search = () => page.getByRole("searchbox", { name: "Search settings" });

failOnConsoleErrors();
beforeEach(async () => {
  await page.viewport(...DESKTOP);
});
const category = (name: string) =>
  page.getByRole("link", { name, exact: true });

describe("the settings page", () => {
  test.each([
    ["light", DESKTOP],
    ["light", PHONE],
    ["dark", DESKTOP],
    ["dark", PHONE],
  ] as const)("fits and passes axe in %s at %s", async (mode, size) => {
    await page.viewport(...size);
    await openPage("/settings", { mode });
    await expect.element(heading("Player settings", 1)).toBeVisible();
    await expect.element(heading("Inventory")).toBeVisible();
    await expectAccessible();
    expect(document.documentElement.scrollWidth).toBe(size[0]);
  });

  test("lists each setting under its category, with its value", async () => {
    await openPage("/settings");
    await expect
      .element(page.getByRole("checkbox", { name: "Global chat" }))
      .toBeChecked();
    await expect
      .element(page.getByRole("combobox", { name: "Voice chat audience" }))
      .toHaveValue("everyone");
    const links = page
      .getByRole("complementary", { name: "Your account" })
      .getByRole("list")
      .getByRole("link");
    expect(links.elements().map((link) => link.textContent)).toEqual([
      "Chat",
      "Notifications",
      "Gameplay",
      "Skills",
      "HUD",
      "Inventory",
    ]);
  });

  test("says why a setting can't be changed", async () => {
    const reason = "The arena is closed for repairs.";
    const sample = sampleSettings();
    await openPage("/settings", {
      answers: {
        settings: () => ({
          ...sample,
          settings: {
            ...sample.settings,
            [PVP]: { status: "unavailable", reason },
          },
        }),
      },
    });
    await expect.element(page.getByText(reason)).toBeVisible();
    expect(
      page.getByRole("checkbox", { name: "PvP", exact: true }).elements(),
    ).toHaveLength(0);
  });

  test("the sidebar follows the page, and back to its top", async () => {
    await openPage("/settings");
    await expect
      .element(category("Chat"))
      .toHaveAttribute("aria-current", "true");
    await category("Skills").click();
    await expect
      .element(category("Skills"))
      .toHaveAttribute("aria-current", "true");
    scrollTo({ top: 0, behavior: "instant" });
    await expect
      .element(category("Chat"))
      .toHaveAttribute("aria-current", "true");
    await expect
      .element(category("Skills"))
      .not.toHaveAttribute("aria-current");
  });

  test("search shows only what matches, here and in the sidebar", async () => {
    await openPage("/settings#settings-search");
    await expect.element(search()).toHaveFocus();
    await userEvent.type(search(), "discord mail");
    await expect.element(heading("Notifications")).toBeVisible();
    expect(page.getByRole("checkbox").elements()).toHaveLength(1);
    expect(page.getByRole("link", { name: "Inventory" }).elements()).toEqual(
      [],
    );
    await expect
      .element(page.getByRole("status").filter({ hasText: "found" }))
      .toHaveTextContent("1 setting found");
    await userEvent.fill(search(), "nothing like this");
    await expect.element(page.getByText(/No settings match/u)).toBeVisible();
  });
});

describe("the frame", () => {
  test("names the player and links their stats", async () => {
    await openPage("/settings", {
      answers: {
        session: () => ({
          playerId: "00000000-0000-0000-0009-000000000001",
          playerName: ".MadeUpBedrock",
        }),
      },
    });
    await expect
      .element(page.getByRole("banner").getByText(".MadeUpBedrock"))
      .toBeVisible();
    await expect.element(page.getByText("Minecraft Bedrock")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "My stats" }))
      .toHaveAttribute(
        "href",
        "https://stats.ts-mc.net/player/00000000-0000-0000-0009-000000000001",
      );
  });

  test("a phone's menu has the categories and sign-out", async () => {
    await page.viewport(...PHONE);
    await openPage("/settings");
    await expect.element(heading("Chat")).toBeVisible();
    await page.getByRole("button", { name: "Open navigation" }).click();
    const menu = page.getByRole("dialog");
    await expect
      .element(menu.getByRole("button", { name: "Sign out" }))
      .toBeVisible();
    await expectAccessible();
    await menu.getByRole("link", { name: "Skills" }).click();
    await expect.element(menu).not.toBeInTheDocument();
    await expect.element(heading("Skills")).toBeInViewport();
  });

  test("signed out, it says how to sign in and why a link failed", async () => {
    await openPage("/settings?login=expired", {
      answers: { session: () => null },
    });
    await expect.element(heading("Sign in from Minecraft")).toBeVisible();
    await expect
      .element(page.getByRole("alert").getByText(/already used/u))
      .toBeVisible();
    await expectAccessible();
  });

  test("a session that ends goes back to signing in", async () => {
    await openPage("/settings", {
      answers: {
        settings: () => {
          throw new Refusal("UNAUTHORIZED");
        },
      },
    });
    await expect.element(heading("Sign in from Minecraft")).toBeVisible();
  });
});
