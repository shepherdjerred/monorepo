import { beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { z } from "zod";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { failOnConsoleErrors } from "@shepherdjerred/storm-theme/testing/console-errors";
import { SettingValue } from "#account/contract.ts";
import type { SaveResult, Settings } from "#account/web/trpc.ts";
import {
  Refusal,
  openPage,
  sampleSettings,
  type Answers,
} from "#account/next/testing/open-page.tsx";

const GLOBAL = "chat.channel.global";
const VOICE = "voice.audience";
const PVP = "towns.pvp";
const COOLDOWN = "You can change PvP once a week. Try again in 5 days.";

const SaveInput = z.object({
  changes: z.array(z.object({ key: z.string(), value: SettingValue })),
});

/** A server and a game, which answers a change only when the test says. */
class Game {
  settings: Settings = sampleSettings();
  readonly sent: { key: string; value: SettingValue }[][] = [];
  refuse: Record<string, string> = {};

  readonly answers: Answers = {
    settings: () => this.settings,
    saveSettings: (input) => {
      const { changes } = SaveInput.parse(input);
      this.sent.push(changes);
      return changes.map(({ key, value }): SaveResult => {
        const reason = this.refuse[key];
        if (reason !== undefined) return { key, status: "refused", reason };
        const id = crypto.randomUUID();
        this.#answer(key, { id, value, result: null });
        return { key, status: "sent", id };
      });
    },
  };

  apply(key: string): void {
    const { id, value } = this.#waiting(key);
    this.#answer(key, { id, value, result: { status: "applied", value } });
    this.settings = {
      ...this.settings,
      settings: {
        ...this.settings.settings,
        [key]: { status: "available", value },
      },
    };
  }

  reject(key: string, reason: string): void {
    const { id, value } = this.#waiting(key);
    this.#answer(key, { id, value, result: { status: "rejected", reason } });
  }

  /** Someone turns a setting off in the game. */
  turnOff(key: string): void {
    this.settings = {
      ...this.settings,
      settings: {
        ...this.settings.settings,
        [key]: { status: "available", value: false },
      },
    };
  }

  #waiting(key: string) {
    const change = this.settings.changes[key];
    if (change === undefined) throw new Error(`${key} was not changed`);
    return change;
  }

  #answer(key: string, change: Settings["changes"][string]): void {
    this.settings = {
      ...this.settings,
      changes: { ...this.settings.changes, [key]: change },
    };
  }
}

const box = (name: string) => page.getByRole("checkbox", { name, exact: true });
const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const text = (words: string) => page.getByText(words, { exact: true });

/** Whether the browser may leave the page without asking. */
const leave = () =>
  dispatchEvent(new Event("beforeunload", { cancelable: true }));

failOnConsoleErrors();
beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("saving", () => {
  test("one Save sends every change, and each says what became of it", async () => {
    const game = new Game();
    await openPage("/settings", { answers: game.answers });
    await expect.element(text("No changes to save")).toBeVisible();
    await box("Global chat").click();
    await page
      .getByRole("combobox", { name: "Voice chat audience" })
      .selectOptions("Off");
    await box("PvP").click();
    await expect.element(text("3 changes not saved")).toBeVisible();
    expect(text("Not saved yet").elements()).toHaveLength(3);
    expect(game.sent).toEqual([]);

    await button("Save").click();
    await expect.element(text("3 waiting for Minecraft")).toBeVisible();
    expect(game.sent).toEqual([
      [
        { key: GLOBAL, value: false },
        { key: VOICE, value: "off" },
        { key: PVP, value: true },
      ],
    ]);
    await expect.element(box("Global chat")).not.toBeChecked();
    await expectAccessible();

    game.apply(GLOBAL);
    game.apply(VOICE);
    game.reject(PVP, COOLDOWN);
    await expect.element(text("2 saved, 1 couldn't be changed")).toBeVisible();
    await expect.element(text(`Not changed. ${COOLDOWN}`)).toBeVisible();
    await expect.element(box("PvP")).not.toBeChecked();
    await expect.element(box("Global chat")).not.toBeChecked();
    await expect
      .element(box("Global chat"))
      .toHaveAccessibleDescription("Receive messages in Global chat. Saved");
  });

  test("a setting the server refuses doesn't lose the others", async () => {
    const game = new Game();
    game.refuse = { [PVP]: "This setting is unavailable." };
    await openPage("/settings", { answers: game.answers });
    await box("PvP").click();
    await box("Global chat").click();
    await button("Save").click();
    await expect
      .element(text("1 waiting for Minecraft, 1 couldn't be changed"))
      .toBeVisible();
    await expect
      .element(text("Not changed. This setting is unavailable."))
      .toBeVisible();
    await expect.element(box("PvP")).not.toBeChecked();
  });

  test("Undo puts everything back and keeps the focus nearby", async () => {
    const game = new Game();
    await openPage("/settings", { answers: game.answers });
    await box("Global chat").click();
    await button("Undo").click();
    await expect.element(box("Global chat")).toBeChecked();
    await expect.element(text("No changes to save")).toBeVisible();
    await expect.element(button("Save")).toHaveFocus();
    // Nothing to save, so nothing is sent.
    await userEvent.keyboard("{Enter}");
    expect(game.sent).toEqual([]);
  });

  test("changing a setting back leaves nothing to save", async () => {
    await openPage("/settings");
    await box("Global chat").click();
    await expect.element(text("1 change not saved")).toBeVisible();
    await box("Global chat").click();
    await expect.element(text("No changes to save")).toBeVisible();
  });

  test("a setting changed back follows the game again", async () => {
    const game = new Game();
    await openPage("/settings", { answers: game.answers });
    await box("Global chat").click();
    await box("Global chat").click();
    game.turnOff(GLOBAL);
    await expect
      .element(box("Global chat"), { timeout: 8000 })
      .not.toBeChecked();
    await expect.element(text("No changes to save")).toBeVisible();
    await box("PvP").click();
    await button("Save").click();
    await expect.element(text("1 waiting for Minecraft")).toBeVisible();
    expect(game.sent).toEqual([[{ key: PVP, value: true }]]);
  });

  test("a setting changed back during its save stays changed back", async () => {
    const game = new Game();
    await openPage("/settings", { answers: game.answers });
    const answered = Promise.withResolvers<null>();
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("saveSettings")) await answered.promise;
      return answer(url, init);
    });
    await box("Global chat").click();
    await button("Save").click();
    await expect.element(text("Saving…")).toBeVisible();
    await box("Global chat").click();
    await expect.element(text("Not saved yet")).toBeVisible();
    expect(leave()).toBe(false);
    answered.resolve(null);
    await expect.element(text("1 change not saved")).toBeVisible();
    await expect.element(box("Global chat")).toBeChecked();
  });

  test("a save that fails keeps the changes", async () => {
    const game = new Game();
    let broken = true;
    await openPage("/settings", {
      answers: {
        ...game.answers,
        saveSettings: (input) => {
          if (broken) throw new Refusal("INTERNAL_SERVER_ERROR");
          return game.answers["saveSettings"]?.(input);
        },
      },
    });
    await box("Global chat").click();
    await button("Save").click();
    await expect
      .element(text("Couldn't save. Your changes are still here."))
      .toBeVisible();
    await expect.element(box("Global chat")).not.toBeChecked();
    broken = false;
    await button("Save").click();
    await expect.element(text("1 waiting for Minecraft")).toBeVisible();
  });

  test("says when a change has to wait for the player to join", async () => {
    const game = new Game();
    await openPage("/settings", { answers: game.answers });
    await box("Global chat").click();
    await button("Save").click();
    await expect.element(text("Waiting for Minecraft")).toBeVisible();
    await expect
      .element(
        text(
          "Waiting for Minecraft. If you're offline, this applies when you next join.",
        ),
        { timeout: 12_000 },
      )
      .toBeVisible();
    // Only Minecraft's answer makes a change saved.
    expect(page.getByText(/saved/iu).elements()).toEqual([]);
  });

  test("results from an earlier visit are not shown again", async () => {
    const game = new Game();
    game.settings = sampleSettings({
      changes: {
        [PVP]: {
          id: crypto.randomUUID(),
          value: true,
          result: { status: "rejected", reason: COOLDOWN },
        },
      },
    });
    await openPage("/settings", { answers: game.answers });
    await expect.element(box("PvP")).toBeVisible();
    expect(text(`Not changed. ${COOLDOWN}`).elements()).toEqual([]);
  });

  test("unsaved changes ask before the page goes away", async () => {
    await openPage("/settings");
    await expect.element(box("Global chat")).toBeVisible();
    expect(leave()).toBe(true);
    await box("Global chat").click();
    await expect.element(text("1 change not saved")).toBeVisible();
    expect(leave()).toBe(false);
  });
});
