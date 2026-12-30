import { expect, it } from "vitest";
import {
  promotionContent,
  promotionManifest,
  promotionTarget,
} from "#activities/promotion/manifest.ts";
import {
  approvedDiscordCopy,
  assertDiscordPayload,
  renderRecentUpdatesCopy,
  resolveTargetDiscordInvite,
  stormDiscordInvites,
} from "./approved-copy.ts";

it("preserves approved apostrophes, newlines and shell metacharacters before dispatch", async () => {
  const content = "A town's $HOME; $(whoami) `literal`\nsecond line";
  const encoded = JSON.stringify({ content });
  const body: unknown = JSON.parse(encoded);
  await expect(
    assertDiscordPayload(
      { endpoint: "discord-send", body },
      Promise.resolve([content]),
    ),
  ).resolves.toBeUndefined();
  await expect(
    assertDiscordPayload(
      {
        endpoint: "discord-send",
        body: { content: content.replace("town's", "towns") },
      },
      Promise.resolve([content]),
    ),
  ).rejects.toThrow("exactly match");
});

it("injects each Discord outreach target's own surface invite and rejects mismatched or legacy invites", async () => {
  const mcadverts = promotionTarget("discord-mcadverts");
  const lfg = promotionTarget("discord-lfg-6-hour");
  const mcadvertsInvite = resolveTargetDiscordInvite(mcadverts);
  const lfgInvite = resolveTargetDiscordInvite(lfg);
  expect(mcadvertsInvite).not.toBe(lfgInvite);
  expect(mcadvertsInvite).not.toBe(stormDiscordInvites.legacy.url);

  const mcadvertsVariants = await approvedDiscordCopy(mcadverts);
  const lfgVariants = await approvedDiscordCopy(lfg);
  expect(mcadvertsVariants[0]).toContain(`Discord: ${mcadvertsInvite}`);
  expect(mcadvertsVariants[0]).not.toContain("{{DISCORD_INVITE}}");
  expect(lfgVariants[0]).toContain(`Discord: ${lfgInvite}`);

  await expect(
    assertDiscordPayload(
      { endpoint: "discord-send", body: { content: mcadvertsVariants[0] } },
      Promise.resolve(mcadvertsVariants),
    ),
  ).resolves.toBeUndefined();

  await expect(
    assertDiscordPayload(
      { endpoint: "discord-send", body: { content: lfgVariants[0] } },
      Promise.resolve(mcadvertsVariants),
    ),
  ).rejects.toThrow("exactly match");

  await expect(
    assertDiscordPayload(
      {
        endpoint: "discord-send",
        body: {
          content: mcadvertsVariants[0]?.replace(
            mcadvertsInvite,
            stormDiscordInvites.legacy.url,
          ),
        },
      },
      Promise.resolve(mcadvertsVariants),
    ),
  ).rejects.toThrow("exactly match");
});

it("provides both editions' joining details and the surface invite in every Discord ad", async () => {
  const adTargets = promotionManifest.targets.filter(
    (target) =>
      target.discord !== undefined && target.discord.slash === undefined,
  );
  expect(adTargets.length).toBeGreaterThan(0);
  for (const target of adTargets) {
    const variants = await approvedDiscordCopy(target);
    expect(variants).toHaveLength(5);
    for (const copy of variants) {
      const javaLine = copy
        .split("\n")
        .find((line) => line.includes("Java Edition"));
      expect(javaLine?.split(" ")).toContain("ts-mc.net");
      expect(copy).toMatch(/Bedrock Edition[^\n]*mc\.ts-mc\.net[^\n]*19132/);
      expect(copy).toContain("https://docs.ts-mc.net/join/");
      expect(copy).toContain(`Discord: ${resolveTargetDiscordInvite(target)}`);
      expect(copy).not.toContain("30004");
      expect(copy.length).toBeLessThanOrEqual(2000);
    }
  }
  expect(
    await approvedDiscordCopy(promotionTarget("disboard-native-bump")),
  ).toEqual([]);
});

it("renders target-specific invites in directory promotionContent and leaves Reddit on join.ts-mc.net", async () => {
  const pmcTarget = promotionTarget("pmc");
  const pmcContent = await promotionContent(pmcTarget);
  expect(pmcContent).toContain(
    `Discord: ${resolveTargetDiscordInvite(pmcTarget)}`,
  );
  expect(pmcContent).not.toContain("{{DISCORD_INVITE}}");

  const redditContent = await promotionContent(
    promotionTarget("reddit-mcservers"),
  );
  expect(redditContent).not.toContain("{{RECENT_UPDATES}}");
  expect(redditContent.match(/https?:\/\/[^)\s]+/g)).toEqual([
    "https://join.ts-mc.net/",
  ]);
});

it("expands {{RECENT_UPDATES}} while fresh and collapses it cleanly once stale", () => {
  const template = "Intro\n\n{{RECENT_UPDATES}}\n\n**How to join**";
  const fresh = renderRecentUpdatesCopy(template, "2026-12-30");
  expect(fresh).toContain("**Recent updates (Dec 29):**");
  expect(fresh).toContain("Simple Voice Chat");
  expect(fresh).not.toContain("{{RECENT_UPDATES}}");

  const stale = renderRecentUpdatesCopy(template, "2027-02-01");
  expect(stale).toBe("Intro\n\n**How to join**");
});
