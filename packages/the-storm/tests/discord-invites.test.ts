import path from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";

const packageRoot = path.resolve(import.meta.dir, "..");
const repoRoot = path.resolve(packageRoot, "../..");

const TargetSummarySchema = z.object({
  id: z.string(),
  discordInviteSurface: z.string().optional(),
  discord: z
    .object({
      slash: z.unknown().optional(),
    })
    .optional(),
});

const TargetManifestSchema = z.object({
  targets: z.array(TargetSummarySchema),
});

async function readRegistry() {
  return RegistrySchema.parse(
    await Bun.file(
      path.join(packageRoot, "promotion/discord-invites.json"),
    ).json(),
  );
}

function assertTargetDiscordSurface(
  target: z.infer<typeof TargetSummarySchema>,
  surfaces: Readonly<Record<string, z.infer<typeof SurfaceSchema>>>,
): void {
  if (target.discordInviteSurface !== undefined) {
    expect(
      surfaces[target.discordInviteSurface],
      `${target.id} surface ${target.discordInviteSurface}`,
    ).toBeDefined();
  }
  if (target.discord !== undefined && target.discord.slash === undefined) {
    expect(
      target.discordInviteSurface,
      `${target.id} requires discordInviteSurface`,
    ).toBeDefined();
  }
}

const SurfaceSchema = z.strictObject({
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
});

const RegistrySchema = z.strictObject({
  version: z.literal(1),
  guildId: z.literal("1043751242649829436"),
  defaultChannelId: z.literal("1043751242649829439"),
  announcementsChannelId: z.string().regex(/^\d{17,20}$/),
  legacy: z.strictObject({
    code: z.literal("TvTCcWnYUT"),
    url: z.literal("https://discord.gg/TvTCcWnYUT"),
    note: z.string().min(1),
  }),
  surfaces: z.record(z.string().regex(/^[a-z0-9-]+$/), SurfaceSchema),
});

it("stores distinct, valid permanent invite codes for every surface", async () => {
  const registry = await readRegistry();
  const seen = new Set<string>([registry.legacy.code]);
  for (const [key, surface] of Object.entries(registry.surfaces)) {
    expect(surface.url, `${key} url matches code`).toBe(
      `https://discord.gg/${surface.code}`,
    );
    expect(seen.has(surface.code), `${key} code is unique`).toBe(false);
    seen.add(surface.code);
  }
});

it("uses a dedicated channel for scheduled announcements", async () => {
  const registry = await readRegistry();
  expect(registry.announcementsChannelId).not.toBe(registry.defaultChannelId);
});

it("validates every discordInviteSurface in targets.json and preview-targets.json", async () => {
  const registry = await readRegistry();
  const manifests = await Promise.all([
    Bun.file(path.join(packageRoot, "promotion/targets.json"))
      .json()
      .then((raw) => TargetManifestSchema.parse(raw)),
    Bun.file(path.join(packageRoot, "promotion/preview-targets.json"))
      .json()
      .then((raw) => TargetManifestSchema.parse(raw)),
  ]);
  for (const manifest of manifests) {
    for (const target of manifest.targets) {
      assertTargetDiscordSurface(target, registry.surfaces);
    }
  }
});

it("keeps in-game, forum, docs, and PMC copy aligned with discord-invites.json", async () => {
  const registry = await readRegistry();
  const inGameUrl = registry.surfaces["in-game"]?.url;
  const forumUrl = registry.surfaces["forum"]?.url;
  const docsUrl = registry.surfaces["docs"]?.url;
  const pmcUrl = registry.surfaces["pmc"]?.url;
  expect(inGameUrl).toBeDefined();
  expect(forumUrl).toBeDefined();
  expect(docsUrl).toBeDefined();
  expect(pmcUrl).toBeDefined();

  const discordYml = await Bun.file(
    path.join(packageRoot, "server/owned/plugins/TheStorm/discord.yml"),
  ).text();
  expect(discordYml).toContain(`inviteUrl: "${String(inGameUrl)}"`);

  const essentialsYml = await Bun.file(
    path.join(packageRoot, "server/owned/plugins/TheStorm/essentials.yml"),
  ).text();
  expect(essentialsYml).toContain(String(inGameUrl));

  const pmcCopy = await Bun.file(
    path.join(packageRoot, "promotion/copy/pmc-description.bbcode.txt"),
  ).text();
  expect(pmcCopy).toContain(String(pmcUrl));

  const directoryCopy = await Bun.file(
    path.join(packageRoot, "promotion/copy/directory-description.txt"),
  ).text();
  expect(directoryCopy).toContain("Discord: {{DISCORD_INVITE}}");
  expect(directoryCopy).not.toContain(registry.legacy.code);

  const forumTemplates = await Bun.file(
    path.join(
      repoRoot,
      "packages/storm-forum/addon/Storm/Forum/_data/templates.xml",
    ),
  ).text();
  expect(forumTemplates).toContain(`href="${String(forumUrl)}"`);

  const docsDiscord = await Bun.file(
    path.join(repoRoot, "packages/ts-mc-docs/src/content/docs/discord.md"),
  ).text();
  expect(docsDiscord).toContain(String(docsUrl));
});
