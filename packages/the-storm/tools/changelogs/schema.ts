import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const NonEmptyText = z.string().trim().min(1);
const IsoDate = z.iso.date();
const HttpsUrl = z
  .url()
  .refine((value) => value.startsWith("https://"), "Must be an https:// URL");

export const UpdateDefaultsSchema = z.strictObject({
  display: z.strictObject({
    motdDays: z.int().positive(),
    tabDays: z.int().positive(),
    joinDays: z.int().positive(),
  }),
  delivery: z.strictObject({
    mailDays: z.int().positive(),
    tipDays: z.int().positive(),
    redditDays: z.int().positive(),
  }),
});

export const UpdateBulletSchema = z.strictObject({
  text: NonEmptyText.max(400),
  sub: z.array(NonEmptyText.max(300)),
});

export const UpdateSectionSchema = z.strictObject({
  title: NonEmptyText.max(80),
  bullets: z.array(UpdateBulletSchema).min(1),
});

export const UpdateTipSchema = z.strictObject({
  text: NonEmptyText.max(260),
  expiresAt: z.union([z.literal(""), IsoDate]),
});

export const UpdateMediaSchema = z.strictObject({
  type: z.enum(["image", "video"]),
  url: HttpsUrl,
  caption: NonEmptyText.max(200),
  section: z.string().trim().max(80),
});

export const UpdateReviewSchema = z.strictObject({
  docsChecked: z.strictObject({
    website: z.boolean(),
    inGameBooks: z.boolean(),
    notes: NonEmptyText.max(400),
  }),
  affectedPlayersMailed: z.strictObject({
    status: z.enum([
      "none-affected",
      "general-update-letter",
      "targeted-and-general",
    ]),
    notes: NonEmptyText.max(400),
  }),
  crossSystemImpact: z.strictObject({
    checked: z.literal(true),
    notes: NonEmptyText.max(400),
  }),
  systemEffects: z.strictObject({
    checked: z.literal(true),
    notes: NonEmptyText.max(400),
  }),
});

export const ReleaseUpdateSchema = z
  .strictObject({
    meta: z.strictObject({
      id: z.string().regex(/^[a-z0-9-]{4,48}$/),
      date: IsoDate,
      headline: NonEmptyText.max(120),
      url: HttpsUrl,
    }),
    inGame: z.strictObject({
      banners: z.strictObject({
        motdLine: NonEmptyText.max(220),
        tabLine: NonEmptyText.max(220),
        joinLine: NonEmptyText.max(200),
      }),
      mail: z.strictObject({
        enabled: z.boolean(),
        body: NonEmptyText.max(2000),
      }),
      tips: z.array(UpdateTipSchema),
    }),
    content: z.strictObject({
      media: z.array(UpdateMediaSchema),
      mediaWaiver: z.string().trim().max(200),
      sections: z.array(UpdateSectionSchema).min(1),
    }),
    distribution: z.strictObject({
      promotion: z.strictObject({
        redditBullets: z.array(NonEmptyText.max(200)).min(1).max(5),
      }),
      review: UpdateReviewSchema,
    }),
  })
  .superRefine((release, ctx) => {
    if (
      release.content.media.length === 0 &&
      release.content.mediaWaiver === ""
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["content", "media"],
        message:
          "Release must include at least one screenshot/video in media[] or an explicit mediaWaiver reason",
      });
    }
    if (!release.distribution.review.docsChecked.website) {
      ctx.addIssue({
        code: "custom",
        path: ["distribution", "review", "docsChecked", "website"],
        message: "Website docs check must be confirmed (true) before release",
      });
    }
    if (!release.distribution.review.docsChecked.inGameBooks) {
      ctx.addIssue({
        code: "custom",
        path: ["distribution", "review", "docsChecked", "inGameBooks"],
        message:
          "In-game books/guides check must be confirmed (true) before release",
      });
    }
    const sectionTitles = new Set(
      release.content.sections.map((section) => section.title),
    );
    for (const [index, item] of release.content.media.entries()) {
      if (item.section !== "" && !sectionTitles.has(item.section)) {
        ctx.addIssue({
          code: "custom",
          path: ["content", "media", index, "section"],
          message: `Media section "${item.section}" does not match any release section`,
        });
      }
    }
  });

export const UpdatesCatalogSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    defaults: UpdateDefaultsSchema,
    releases: z.array(ReleaseUpdateSchema).min(1),
  })
  .superRefine((catalog, ctx) => {
    const seen = new Set<string>();
    for (const [index, release] of catalog.releases.entries()) {
      if (seen.has(release.meta.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["releases", index, "meta", "id"],
          message: `Duplicate release id: ${release.meta.id}`,
        });
      }
      seen.add(release.meta.id);
      if (index > 0) {
        const previous = catalog.releases[index - 1];
        if (previous !== undefined && release.meta.date > previous.meta.date) {
          ctx.addIssue({
            code: "custom",
            path: ["releases", index, "meta", "date"],
            message: `Releases must be ordered newest-first (${release.meta.date} after ${previous.meta.date})`,
          });
        }
      }
    }
  });

export type UpdateMedia = z.infer<typeof UpdateMediaSchema>;
export type ReleaseUpdate = z.infer<typeof ReleaseUpdateSchema>;
export type UpdatesCatalog = z.infer<typeof UpdatesCatalogSchema>;

export const UPDATES_JSON_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../server/owned/plugins/TheStorm/updates.json",
);

export function parseUpdatesJson(raw: string): UpdatesCatalog {
  const parsed: unknown = JSON.parse(raw);
  return UpdatesCatalogSchema.parse(parsed);
}

export async function loadUpdatesCatalog(
  filePath = UPDATES_JSON_PATH,
): Promise<UpdatesCatalog> {
  const raw = await Bun.file(filePath).text();
  return parseUpdatesJson(raw);
}

function daysBetween(olderIsoDate: string, newerIsoDate: string): number {
  const older = Date.parse(`${olderIsoDate}T00:00:00Z`);
  const newer = Date.parse(`${newerIsoDate}T00:00:00Z`);
  return Math.floor((newer - older) / 86_400_000);
}

export function pacificDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function latestFreshReleaseForReddit(
  catalog: UpdatesCatalog,
  todayIso: string = pacificDate(),
): ReleaseUpdate | undefined {
  const latest = catalog.releases[0];
  if (latest === undefined) return undefined;
  const age = daysBetween(latest.meta.date, todayIso);
  if (age < 0 || age > catalog.defaults.delivery.redditDays) return undefined;
  return latest;
}

export function releasesSinceDate(
  catalog: UpdatesCatalog,
  sinceIsoDate: string,
): ReleaseUpdate[] {
  return catalog.releases.filter(
    (release) => release.meta.date >= sinceIsoDate,
  );
}
