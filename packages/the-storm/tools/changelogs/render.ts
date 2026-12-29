import type { ReleaseUpdate, UpdateMedia } from "./schema.ts";

function formatShortDate(isoDate: string): string {
  const date = new Date(`${isoDate}T12:00:00Z`);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/**
 * Renders a release in Jerred's casual lowercase Discord `#updates` format.
 * Kept under Discord's 2,000-character message limit; callers should verify length.
 */
export function renderDiscordUpdate(release: ReleaseUpdate): string {
  const lines: string[] = [
    "hello",
    "",
    "some updates from the last few days",
    "",
  ];
  for (const section of release.content.sections) {
    for (const bullet of section.bullets) {
      lines.push(`- ${bullet.text}`);
      for (const sub of bullet.sub) {
        lines.push(`  - ${sub}`);
      }
    }
  }
  if (release.content.media.length > 0) {
    lines.push("");
    for (const item of release.content.media) {
      lines.push(`${item.caption} ${item.url}`);
    }
  }
  lines.push("");
  lines.push(`more details on the forum: ${release.meta.url}`);
  return lines.join("\n");
}

function renderMediaBbcode(item: UpdateMedia): string[] {
  if (item.type === "image") {
    return [`[IMG]${item.url}[/IMG]`, `[I]${item.caption}[/I]`];
  }
  return [`[URL=${item.url}]Watch demo: ${item.caption}[/URL]`];
}

function inlineMarkdownToBbcode(text: string): string {
  return text.replaceAll(/`([^`]+)`/g, "[B]$1[/B]");
}

export type ForumAnnouncementPayload = {
  key: string;
  authorId: number;
  node: "news";
  title: string;
  message: string;
};

function groupMedia(media: readonly UpdateMedia[]): {
  bySection: Map<string, UpdateMedia[]>;
  unattached: UpdateMedia[];
} {
  const bySection = new Map<string, UpdateMedia[]>();
  const unattached: UpdateMedia[] = [];
  for (const item of media) {
    if (item.section === "") {
      unattached.push(item);
    } else {
      const list = bySection.get(item.section) ?? [];
      list.push(item);
      bySection.set(item.section, list);
    }
  }
  return { bySection, unattached };
}

function renderSectionBbcode(
  section: ReleaseUpdate["content"]["sections"][number],
): string {
  const lines: string[] = [`[B]${section.title}[/B]`, "[LIST]"];
  for (const bullet of section.bullets) {
    lines.push(`[*]${inlineMarkdownToBbcode(bullet.text)}`);
    if (bullet.sub.length > 0) {
      lines.push("[LIST]");
      for (const sub of bullet.sub) {
        lines.push(`[*]${inlineMarkdownToBbcode(sub)}`);
      }
      lines.push("[/LIST]");
    }
  }
  lines.push("[/LIST]");
  return lines.join("\n");
}

/**
 * Renders a release as a XenForo `storm:announce` JSON payload targeting `node: "news"`
 * (which automatically appears on the `https://ts-mc.net/` homepage portal).
 */
export function renderForumAnnouncement(
  release: ReleaseUpdate,
  authorId = 1,
): ForumAnnouncementPayload {
  const dateLabel = formatShortDate(release.meta.date);
  const title = `What's new on The Storm: ${release.meta.headline} · ${dateLabel}`;
  const blocks: string[] = ["Hey all!"];
  const { bySection, unattached } = groupMedia(release.content.media);

  for (const section of release.content.sections) {
    blocks.push(renderSectionBbcode(section));
    for (const item of bySection.get(section.title) ?? []) {
      blocks.push(renderMediaBbcode(item).join("\n"));
    }
  }

  for (const item of unattached) {
    blocks.push(renderMediaBbcode(item).join("\n"));
  }

  blocks.push(
    [
      "[B]Java[/B]  ts-mc.net",
      "[B]Bedrock[/B]  mc.ts-mc.net, port 19132",
      "[URL=https://docs.ts-mc.net/join/]How to join[/URL] · [URL=https://livemap.ts-mc.net/]LiveMap[/URL] · [URL=https://stats.ts-mc.net/]Stats[/URL]",
    ].join("\n"),
  );

  return {
    key: `changelog-${release.meta.id}`,
    authorId,
    node: "news",
    title,
    message: blocks.join("\n\n"),
  };
}

/**
 * Renders a concise markdown block for Reddit repost `{{RECENT_UPDATES}}` expansion.
 */
export function renderRedditRecentUpdates(release: ReleaseUpdate): string {
  const dateLabel = formatShortDate(release.meta.date);
  const bullets = release.distribution.promotion.redditBullets.map(
    (line) => `- ${line}`,
  );
  return [`**Recent updates (${dateLabel}):**`, ...bullets].join("\n");
}
