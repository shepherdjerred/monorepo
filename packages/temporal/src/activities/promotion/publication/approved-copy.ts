import discordInvites from "@shepherdjerred/the-storm/promotion/discord-invites.json" with { type: "json" };
import {
  latestFreshReleaseForReddit,
  pacificDate,
  renderRedditRecentUpdates,
  shippedUpdatesCatalog,
} from "@shepherdjerred/the-storm/changelogs";
import { z } from "zod/v4";
import { PromotionControlError } from "#activities/promotion/control-error.ts";
import type { PromotionTarget } from "#shared/promotion/model.ts";

const DISCORD_INVITE_TOKEN = "{{DISCORD_INVITE}}";
const RECENT_UPDATES_TOKEN = "{{RECENT_UPDATES}}";
const stormUpdatesCatalog = shippedUpdatesCatalog;

const DiscordInvitesSchema = z.strictObject({
  version: z.literal(1),
  guildId: z.string().regex(/^\d+$/),
  defaultChannelId: z.string().regex(/^\d+$/),
  announcementsChannelId: z.string().regex(/^\d{17,20}$/),
  legacy: z.strictObject({
    code: z.string().regex(/^[a-z0-9-]+$/i),
    url: z.string().regex(/^https:\/\/discord\.gg\/[a-z0-9-]+$/i),
    note: z.string().min(1),
  }),
  surfaces: z.record(
    z.string().regex(/^[a-z0-9-]+$/),
    z.strictObject({
      code: z.string().regex(/^[a-z0-9-]+$/i),
      url: z.string().regex(/^https:\/\/discord\.gg\/[a-z0-9-]+$/i),
      category: z.enum([
        "web",
        "in-game",
        "discord-outreach",
        "directory",
        "web-forum",
      ]),
      description: z.string().min(1),
    }),
  ),
});

export const stormDiscordInvites = DiscordInvitesSchema.parse(discordInvites);

export function resolveTargetDiscordInvite(target: PromotionTarget): string {
  const key = target.discordInviteSurface;
  if (key === undefined)
    throw new Error(
      `Promotion target ${target.id} has no discordInviteSurface`,
    );
  const surface = stormDiscordInvites.surfaces[key];
  if (surface === undefined)
    throw new Error(
      `Promotion target ${target.id} references unknown Discord invite surface: ${key}`,
    );
  return surface.url;
}

export function renderRecentUpdatesCopy(
  template: string,
  todayIso: string = pacificDate(),
): string {
  if (!template.includes(RECENT_UPDATES_TOKEN)) return template;
  const fresh = latestFreshReleaseForReddit(stormUpdatesCatalog, todayIso);
  if (fresh === undefined) {
    return template
      .replaceAll(`\n\n${RECENT_UPDATES_TOKEN}\n\n`, "\n\n")
      .replaceAll(`${RECENT_UPDATES_TOKEN}\n\n`, "")
      .replaceAll(`\n\n${RECENT_UPDATES_TOKEN}`, "")
      .replaceAll(RECENT_UPDATES_TOKEN, "");
  }
  return template.replaceAll(
    RECENT_UPDATES_TOKEN,
    renderRedditRecentUpdates(fresh),
  );
}

export function renderDirectoryCopy(
  template: string,
  target: PromotionTarget,
): string {
  if (!template.includes(DISCORD_INVITE_TOKEN)) return template;
  const inviteUrl =
    target.discordInviteSurface === undefined
      ? target.discord?.slash !== undefined || target.action === "pending"
        ? "(managed separately)"
        : resolveTargetDiscordInvite(target)
      : resolveTargetDiscordInvite(target);
  const rendered = template.replaceAll(DISCORD_INVITE_TOKEN, inviteUrl);
  if (rendered.includes("{{"))
    throw new Error(`Unresolved copy placeholder for target ${target.id}`);
  return rendered;
}

/** Machine-readable approved variants; the agent selects one without rewriting it. */
export async function approvedDiscordCopy(
  target: PromotionTarget,
): Promise<string[]> {
  if (target.discord?.slash !== undefined) return [];
  const root = import.meta.url.startsWith("file:///$bunfs/")
    ? new URL("file:///app/packages/the-storm/promotion/copy/")
    : new URL(
        "copy/",
        import.meta.resolve("@shepherdjerred/the-storm/promotion/targets.json"),
      );
  const fullText = await Bun.file(
    new URL("directory-description.txt", root),
  ).text();
  const shortText = await Bun.file(
    new URL("short-descriptions.txt", root),
  ).text();
  const invite = resolveTargetDiscordInvite(target);
  const full = renderDirectoryCopy(fullText.trim(), target);
  if (!full.includes(invite))
    throw new Error(
      `Rendered Discord copy for ${target.id} is missing its surface invite`,
    );
  const joinDetails = [
    "Java Edition: ts-mc.net",
    "Bedrock Edition: mc.ts-mc.net (port 19132)",
    "Joining instructions, including consoles: https://docs.ts-mc.net/join/",
    `Discord: ${invite}`,
  ].join("\n");
  const short = shortText
    .trim()
    .split(/\n\s*\n/)
    .map((block) => {
      const copy = block.split("\n").slice(1).join("\n").trim();
      if (copy === "") throw new Error("Approved Discord copy is empty");
      return `${copy}\n\n${joinDetails}`;
    });
  return [full, ...short];
}

export async function assertDiscordPayload(
  tool: { endpoint: string; body?: unknown },
  variants: Promise<string[]>,
) {
  if (tool.endpoint !== "discord-send") return;
  const { content } = z.object({ content: z.string() }).parse(tool.body);
  const approved = await variants;
  if (!approved.includes(content))
    throw new PromotionControlError(
      "approved-messages.json",
      "unapproved_payload",
    );
}
