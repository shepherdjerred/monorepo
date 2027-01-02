import { z } from "zod";
import {
  EventContentSchema,
  type EventActivity,
  type EventContent,
  type EventTextBlock,
} from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";

/**
 * Turns The Storm's `seasonal.yml` into what the Events pages show. The result
 * is committed as `content.json`, which a test keeps equal to the source. Every
 * sentence here restates a setting; none adds a fact.
 */

const text = z.string().trim().min(1);
const count = z.number().int().nonnegative();
const named = { id: text, name: text };
const metric = z.object({ source: text });

const ActivitySchema = z.discriminatedUnion("type", [
  z.object({
    ...named,
    type: z.literal("doors"),
    schedule: z.discriminatedUnion("type", [
      z.object({ type: z.literal("advent") }),
      z.object({ type: z.literal("daily"), visitsPerDay: count }),
    ]),
    doors: z.array(z.unknown()).min(1),
  }),
  z.object({
    ...named,
    type: z.literal("hunt"),
    items: z.array(z.unknown()).min(1),
    tiers: z.array(z.object({ finds: count })).min(1),
  }),
  z.object({
    ...named,
    type: z.literal("goal"),
    howTo: text,
    metric,
    minContribution: count,
    tiers: z.array(z.object({ at: count })).min(1),
  }),
  z.object({
    ...named,
    type: z.literal("contest"),
    metric,
    prizes: z.array(z.object({ toRank: count })).min(1),
  }),
  z.object({ ...named, type: z.literal("quests") }),
  z.object({ ...named, type: z.literal("shop"), catalog: text }),
  z.object({ ...named, type: z.literal("npc") }),
  z.object({
    ...named,
    type: z.literal("drops"),
    table: z.array(z.object({ material: text, mobs: z.array(text) })).min(1),
  }),
  z.object({
    ...named,
    type: z.literal("xpBoost"),
    factor: z.number().positive(),
    weekendsOnly: z.boolean(),
  }),
]);
type Activity = z.infer<typeof ActivitySchema>;

const SeasonalFileSchema = z.object({
  timeZone: z.literal("America/Los_Angeles"),
  events: z.array(
    z.object({
      id: z.string().regex(/^[a-z][a-z_]*$/u),
      title: text,
      theme: text,
      currency: text,
      firstDay: text,
      lastDay: text,
      shopGraceDays: count,
      commandAlias: z.string(),
      copy: z.object({ tagline: text, forum: z.object({ body: text }) }),
      activities: z.array(ActivitySchema).min(1),
    }),
  ),
});

const NUMBER = new Intl.NumberFormat("en-US");
const LIST = new Intl.ListFormat("en-US");

function words(ids: readonly string[]): string {
  return LIST.format(ids.map((id) => inWords(id.toLowerCase())));
}

function activityRules(activity: Activity): readonly string[] {
  switch (activity.type) {
    case "doors": {
      const doors = `${NUMBER.format(activity.doors.length)} doors around Spawn.`;
      return activity.schedule.type === "advent"
        ? [doors, "A new one opens each day, for one visit."]
        : [doors, "Each one can be opened once a day."];
    }
    case "hunt": {
      const at = activity.tiers.map((tier) => NUMBER.format(tier.finds));
      return [
        `${NUMBER.format(activity.items.length)} to find.`,
        `Rewards at ${LIST.format(at)} finds.`,
      ];
    }
    case "goal": {
      const at = activity.tiers.map((tier) => NUMBER.format(tier.at));
      return [
        `${activity.howTo}.`,
        `Server milestones at ${LIST.format(at)}.`,
        `Add at least ${NUMBER.format(activity.minContribution)} yourself to share the rewards.`,
      ];
    }
    case "contest": {
      const last = Math.max(...activity.prizes.map(({ toRank }) => toRank));
      return [`The top ${NUMBER.format(last)} win prizes when it ends.`];
    }
    case "shop":
      return [`Open it with /shop ${activity.catalog}.`];
    case "drops":
      return activity.table.map(
        ({ material, mobs }) =>
          `${inWords(material.toLowerCase())} can drop from: ${words(mobs).toLowerCase()}.`,
      );
    case "xpBoost":
      return [
        `${String(activity.factor)}× skill XP ${activity.weekendsOnly ? "on weekends" : "every day"} of the event.`,
      ];
    case "quests":
    case "npc":
      return [];
  }
}

function eventActivity(activity: Activity): EventActivity {
  const outOf =
    activity.type === "hunt"
      ? activity.items.length
      : activity.type === "doors" && activity.schedule.type === "advent"
        ? activity.doors.length
        : null;
  const name = activity.name.charAt(0).toUpperCase() + activity.name.slice(1);
  return {
    id: activity.id,
    name,
    kind: activity.type,
    rules: [...activityRules(activity)],
    howTo: activity.type === "goal" ? `${activity.howTo}.` : null,
    outOf,
  };
}

/** Plain text of a line of forum BBCode. An unknown tag fails. */
function plain(line: string): string {
  const stripped = line.replaceAll(
    /\[\/?(?:B|I|ICODE|URL)(?:='[^']*')?\]/gu,
    "",
  );
  const left = /\[\/?[*A-Z][^\]]*\]/u.exec(stripped);
  if (left !== null) throw new Error(`Unknown forum tag ${left[0]}`);
  return stripped.trim();
}

/** The forum announcement as paragraphs and lists, without its pictures. */
export function forumBlocks(body: string): EventTextBlock[] {
  const blocks: EventTextBlock[] = [];
  let list: string[] | null = null;
  for (const line of body.replaceAll(/\[IMG\].*?\[\/IMG\]/gu, "").split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed === "[LIST]") {
      list = [];
    } else if (trimmed === "[/LIST]") {
      if (list === null) throw new Error("A forum list closed before it began");
      blocks.push({ type: "list", items: list });
      list = null;
    } else if (list === null) {
      blocks.push({ type: "text", text: plain(trimmed) });
    } else {
      if (!trimmed.startsWith("[*]"))
        throw new Error(`A forum list line without [*]: ${trimmed}`);
      list.push(plain(trimmed.slice(3)));
    }
  }
  if (list !== null) throw new Error("A forum list was never closed");
  return blocks;
}

export function projectEvents(source: unknown): EventContent[] {
  return SeasonalFileSchema.parse(source)
    .events.toSorted((left, right) =>
      left.firstDay.localeCompare(right.firstDay),
    )
    .map((event) =>
      EventContentSchema.parse({
        id: event.id,
        slug: event.id.replaceAll("_", "-"),
        title: event.title,
        theme: event.theme,
        firstDay: event.firstDay,
        lastDay: event.lastDay,
        // The source wraps its descriptions in MiniMessage colour tags.
        tagline: event.copy.tagline.replaceAll(/<\/?[a-z_]+>/giu, "").trim(),
        command: event.commandAlias === "" ? "seasonal" : event.commandAlias,
        currency: inWords(event.currency)
          .split(" ")
          .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
          .join(" "),
        shopGraceDays: event.shopGraceDays,
        about: forumBlocks(event.copy.forum.body),
        activities: event.activities.map(eventActivity),
      }),
    );
}

// Rewrites content.json after seasonal.yml changes; format it afterwards.
if (import.meta.main) {
  const source = new URL(
    "../../../../../the-storm/server/owned/plugins/TheStorm/seasonal.yml",
    import.meta.url,
  );
  const events = projectEvents(Bun.YAML.parse(await Bun.file(source).text()));
  await Bun.write(
    new URL("content.json", import.meta.url),
    `${JSON.stringify(events, null, 2)}\n`,
  );
}
