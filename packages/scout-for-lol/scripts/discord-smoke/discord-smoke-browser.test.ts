import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  captureDiscordMessage,
  verifyPinchTabProfile,
  type DiscordSmokeBrowser,
} from "./discord-smoke-browser.ts";

const PROFILE = "scout-discord-smoke";
const CHANNEL_URL = "https://discord.com/channels/1/2";

let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "discord-smoke-browser-"));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** A toolkit browser with one profile; records every command it was given. */
function fakeBrowser(
  options: {
    profiles?: { name: string; running: boolean }[];
    tabs?: { id: string; url: string }[];
    location?: string;
    pages?: string[];
  } = {},
) {
  const commands: string[] = [];
  const pages = [...(options.pages ?? [""])];
  let clock = 0;
  const browser: DiscordSmokeBrowser = {
    now: () => clock,
    sleep: (milliseconds) => {
      clock += milliseconds;
      return Promise.resolve();
    },
    run: (args) => {
      commands.push(args.join(" "));
      const answers: Record<string, unknown> = {
        "profile list": options.profiles ?? [{ name: PROFILE, running: true }],
        "tab list": options.tabs ?? [{ id: "tab-1", url: "about:blank" }],
        "open https:": { id: "tab-new", url: CHANNEL_URL },
        "url --tab": { url: options.location ?? CHANNEL_URL },
      };
      const key = args.join(" ");
      if (key.startsWith("text --tab")) {
        const text = pages.length > 1 ? pages.shift() : pages[0];
        return Promise.resolve(JSON.stringify({ text }));
      }
      const answer = Object.entries(answers).find(([prefix]) =>
        key.startsWith(prefix),
      )?.[1];
      return Promise.resolve(JSON.stringify(answer ?? {}));
    },
  };
  return { browser, commands, elapsed: () => clock };
}

describe("verifyPinchTabProfile", () => {
  test("reuses the profile's open tab", async () => {
    const fake = fakeBrowser();
    await verifyPinchTabProfile(PROFILE, "1", "2", fake.browser);
    expect(fake.commands).toContain(`nav ${CHANNEL_URL} --tab tab-1 --json`);
    expect(
      fake.commands.filter((command) => command.startsWith("open ")),
    ).toEqual([]);
  });

  test("starts a stopped profile and opens a tab when it has none", async () => {
    const fake = fakeBrowser({
      profiles: [{ name: PROFILE, running: false }],
      tabs: [],
    });
    await verifyPinchTabProfile(PROFILE, "1", "2", fake.browser);
    expect(fake.commands).toContain(`profile start ${PROFILE} --json`);
    expect(fake.commands).toContain("url --tab tab-new --json");
  });

  test.each([
    [{ profiles: [] }, "does not exist"],
    [
      { location: "https://discord.com/login?redirect_to=x" },
      "is not signed into Discord",
    ],
    [
      { location: "https://discord.com/channels/@me" },
      "could not open the smoke channel",
    ],
  ])("rejects an unusable profile: %j", async (options, message) => {
    const fake = fakeBrowser(options);
    await expect(
      verifyPinchTabProfile(PROFILE, "1", "2", fake.browser),
    ).rejects.toThrow(message);
  });
});

function capture(browser: DiscordSmokeBrowser, outputPath: string) {
  return captureDiscordMessage({
    profileName: PROFILE,
    guildId: "1",
    channelId: "2",
    messageId: "3",
    expectedVisibleFragments: ["Victory", "Ahri"],
    outputPath,
    browser,
  });
}

describe("captureDiscordMessage", () => {
  test("waits for the whole receipt before taking the screenshot", async () => {
    const fake = fakeBrowser({ pages: ["Loading", "Victory", "Victory Ahri"] });
    const outputPath = path.join(directory, "nested", "receipt.png");
    await capture(fake.browser, outputPath);
    expect(fake.elapsed()).toBe(1000);
    expect(fake.commands.at(-1)).toBe(
      `screenshot --tab tab-1 -o ${outputPath} --format png`,
    );
    const parent = await stat(path.dirname(outputPath));
    expect(parent.isDirectory()).toBe(true);
  });

  test("names the missing text after 30 seconds and takes no screenshot", async () => {
    const fake = fakeBrowser({ pages: ["Victory"] });
    await expect(
      capture(fake.browser, path.join(directory, "never.png")),
    ).rejects.toThrow("did not visibly render expected receipt text: Ahri");
    expect(fake.elapsed()).toBe(30_000);
    expect(
      fake.commands.filter((command) => command.startsWith("screenshot")),
    ).toEqual([]);
  });
});
