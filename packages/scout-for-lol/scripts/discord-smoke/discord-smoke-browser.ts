import type {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  DiscordMessageIdSchema,
} from "@scout-for-lol/data";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readPipedProcess } from "./discord-smoke-process.ts";

const ProfileSchema = z.object({
  name: z.string().min(1),
  running: z.boolean(),
});
const TabSchema = z.object({
  id: z.string().min(1),
  url: z.string(),
});
const BrowserLocationSchema = z.object({
  url: z.url(),
});
const BrowserTextSchema = z.object({ text: z.string() });

export type DiscordSmokeBrowser = {
  readonly run: (args: readonly string[]) => Promise<string>;
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
};

async function runBrowserJson(
  browser: DiscordSmokeBrowser,
  args: readonly string[],
): Promise<unknown> {
  const stdout = await browser.run(args);
  const parsed: unknown = JSON.parse(stdout);
  return parsed;
}

async function runBrowser(args: readonly string[]): Promise<string> {
  const child = Bun.spawn(["toolkit", "browser", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return readPipedProcess(child, "toolkit browser command failed");
}

const toolkitBrowser: DiscordSmokeBrowser = {
  run: runBrowser,
  now: Date.now,
  sleep: async (milliseconds) => {
    await Bun.sleep(milliseconds);
  },
};

async function ensureProfileTab(
  browser: DiscordSmokeBrowser,
  profileName: string,
  url: string,
): Promise<string> {
  const profiles = z
    .array(ProfileSchema)
    .parse(await runBrowserJson(browser, ["profile", "list", "--json"]));
  const profile = profiles.find((candidate) => candidate.name === profileName);
  if (profile === undefined) {
    throw new Error(
      `Browser profile ${profileName} does not exist; create it with \`toolkit browser profile start ${profileName} --headed\` and sign into Discord once`,
    );
  }
  if (!profile.running) {
    await runBrowserJson(browser, ["profile", "start", profileName, "--json"]);
  }
  const tabs = z
    .array(TabSchema)
    .parse(
      await runBrowserJson(browser, [
        "tab",
        "list",
        "--profile",
        profileName,
        "--json",
      ]),
    );
  const existing = tabs[0];
  if (existing !== undefined) {
    await runBrowserJson(browser, ["nav", url, "--tab", existing.id, "--json"]);
    return existing.id;
  }
  const opened = TabSchema.parse(
    await runBrowserJson(browser, [
      "open",
      url,
      "--profile",
      profileName,
      "--json",
    ]),
  );
  return opened.id;
}

export async function verifyPinchTabProfile(
  profileName: string,
  guildId: string,
  channelId: string,
  browser: DiscordSmokeBrowser = toolkitBrowser,
): Promise<void> {
  const channelUrl = `https://discord.com/channels/${guildId}/${channelId}`;
  const tabId = await ensureProfileTab(browser, profileName, channelUrl);
  const location = BrowserLocationSchema.parse(
    await runBrowserJson(browser, ["url", "--tab", tabId, "--json"]),
  );
  if (new URL(location.url).pathname.startsWith("/login")) {
    throw new Error(
      `Browser profile ${profileName} is not signed into Discord; complete the one-time headed login (\`toolkit browser profile start ${profileName} --headed\`) before smoke testing`,
    );
  }
  if (location.url !== channelUrl) {
    throw new Error(
      `Browser profile ${profileName} could not open the smoke channel; reached ${location.url}`,
    );
  }
}

export async function captureDiscordMessage(input: {
  readonly profileName: string;
  readonly guildId: z.input<typeof DiscordGuildIdSchema>;
  readonly channelId: z.input<typeof DiscordChannelIdSchema>;
  readonly messageId: z.input<typeof DiscordMessageIdSchema>;
  readonly expectedVisibleFragments: readonly string[];
  readonly outputPath: string;
  readonly browser?: DiscordSmokeBrowser | undefined;
}): Promise<void> {
  const browser = input.browser ?? toolkitBrowser;
  const messageUrl = `https://discord.com/channels/${input.guildId}/${input.channelId}/${input.messageId}`;
  const tabId = await ensureProfileTab(browser, input.profileName, messageUrl);
  const deadline = browser.now() + 30_000;
  let lastText = "";
  while (browser.now() < deadline) {
    const page = BrowserTextSchema.parse(
      await runBrowserJson(browser, ["text", "--tab", tabId, "--json"]),
    );
    lastText = page.text;
    if (
      input.expectedVisibleFragments.every((fragment) =>
        lastText.includes(fragment),
      )
    ) {
      break;
    }
    await browser.sleep(500);
  }
  for (const fragment of input.expectedVisibleFragments) {
    if (!lastText.includes(fragment)) {
      throw new Error(
        `Discord client did not visibly render expected receipt text: ${fragment}`,
      );
    }
  }
  await mkdir(path.dirname(input.outputPath), { recursive: true });
  await browser.run([
    "screenshot",
    "--tab",
    tabId,
    "-o",
    input.outputPath,
    "--format",
    "png",
  ]);
}
