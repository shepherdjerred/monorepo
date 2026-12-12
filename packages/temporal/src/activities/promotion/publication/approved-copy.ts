import discordInvites from "@shepherdjerred/the-storm/promotion/discord-invites.json" with { type: "json" };
import { z } from "zod/v4";
import { PromotionControlError } from "#activities/promotion/control-error.ts";
import type { PromotionTarget } from "#shared/promotion/model.ts";

const DISCORD_INVITE_TOKEN = "{{DISCORD_INVITE}}";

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
  const root = new URL(
    "copy/",
    import.meta.resolve("@shepherdjerred/the-storm/promotion/targets.json"),
  );
  const fullText = await Bun.file(
    new URL("directory-description.txt", root),
  ).text();
  const shortText = await Bun.file(
    new URL("short-descriptions.txt", root),
  ).text();
  const full = renderDirectoryCopy(fullText.trim(), target);
  if (!full.includes(resolveTargetDiscordInvite(target)))
    throw new Error(
      `Rendered Discord copy for ${target.id} is missing its surface invite`,
    );
  const short = shortText
    .trim()
    .split(/\n\s*\n/)
    .map((block) => block.split("\n").slice(1).join("\n").trim());
  if (full === "" || short.includes(""))
    throw new Error("Approved copy is empty");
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
