import manifest from "@shepherdjerred/the-storm/promotion/targets.json" with { type: "json" };
import {
  renderDirectoryCopy,
  renderRecentUpdatesCopy,
  resolveTargetDiscordInvite,
} from "#activities/promotion/publication/approved-copy.ts";
import {
  PromotionManifestSchema,
  type PromotionTarget,
} from "#shared/promotion/model.ts";
import { z } from "zod/v4";

export const promotionManifest = PromotionManifestSchema.parse(manifest);
for (const target of promotionManifest.targets) {
  if (target.discordInviteSurface !== undefined)
    resolveTargetDiscordInvite(target);
}

export function promotionTarget(id: string): PromotionTarget {
  const target = promotionManifest.targets.find((item) => item.id === id);
  if (target === undefined) throw new Error(`Unknown promotion target: ${id}`);
  return target;
}

async function redditTitle(
  target: PromotionTarget,
  root: URL,
): Promise<string> {
  const pathname = new URL(target.url).pathname;
  const community = /^\/r\/(\w+)\/?$/i.exec(pathname)?.[1];
  if (
    community === undefined ||
    target.content !== `reddit-${community.toLowerCase().replaceAll("_", "-")}`
  )
    throw new Error(
      `Reddit copy does not match the destination for ${target.id}`,
    );

  if (target.title !== undefined) return target.title;

  const titleSource = await Bun.file(
    new URL("copy/reddit-titles.txt", root),
  ).text();
  const [title, ...duplicates] = titleSource
    .trim()
    .split(/\r?\n\s*\n/)
    .map((block) => block.split(/\r?\n/))
    .filter(([name]) => name?.toLowerCase() === `r/${community.toLowerCase()}`);
  if (title?.length !== 2 || duplicates.length > 0)
    throw new Error(`Expected one approved Reddit title for r/${community}`);
  return z.string().trim().min(1).parse(title[1]);
}

export async function promotionContent(
  target: PromotionTarget,
): Promise<string> {
  const root = import.meta.url.startsWith("file:///$bunfs/")
    ? new URL("file:///app/packages/the-storm/promotion/")
    : new URL(
        ".",
        import.meta.resolve("@shepherdjerred/the-storm/promotion/targets.json"),
      );
  const directory = target.content === "directory";
  const title = directory ? target.title : await redditTitle(target, root);
  const files = directory
    ? ["directory-description.txt", "short-descriptions.txt"]
    : [`${target.content}.md`];
  const content = await Promise.all(
    files.map(async (file) => {
      const raw = await Bun.file(new URL(`copy/${file}`, root)).text();
      const rendered =
        file === "directory-description.txt"
          ? renderDirectoryCopy(raw, target)
          : renderRecentUpdatesCopy(raw);
      return `${file}:\n${rendered}`;
    }),
  );
  return [
    ...(title === undefined
      ? []
      : [
          `Assigned title: ${title}\nUse this supplied title for the assigned destination.`,
        ]),
    ...content,
  ].join("\n\n");
}

/** Inventory reference for locating placements; scheduling belongs to the caller. */
export async function promotionMaintenanceContext(): Promise<string> {
  const inventory = import.meta.url.startsWith("file:///$bunfs/")
    ? new URL("file:///app/packages/the-storm/promotion/manifest.md")
    : new URL(
        "manifest.md",
        import.meta.resolve("@shepherdjerred/the-storm/promotion/targets.json"),
      );
  const text = await Bun.file(inventory).text();
  const end = text.indexOf("## Accounts");
  if (end === -1)
    throw new Error("Promotion inventory is missing its account boundary");
  return text.slice(0, end);
}
