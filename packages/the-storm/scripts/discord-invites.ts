#!/usr/bin/env bun
/**
 * Manages The Storm's per-surface permanent Discord invites recorded in
 * `promotion/discord-invites.json`.
 *
 * Commands:
 *   bun scripts/discord-invites.ts check            # Public HTTP 200 & expiry check
 *   bun scripts/discord-invites.ts sync             # Mint missing permanent invites
 *   bun scripts/discord-invites.ts report [--json]  # Show live invite usage counts
 */
import path from "node:path";
import { z } from "zod";

const DISCORD_API = "https://discord.com/api/v10";
const BOT_OP_VAULT_PARTS = ["v64ocnykdqju4", "ui6j6pua56xw4"] as const;
const BOT_OP_ITEM_PARTS = ["yqp25gif2grm5", "gkg6l44e6vmxy"] as const;
const BOT_OP_REF = `op://${BOT_OP_VAULT_PARTS.join("")}/${BOT_OP_ITEM_PARTS.join("")}/DISCORD_BOT_TOKEN`;

function printLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

const SurfaceCategorySchema = z.enum([
  "web",
  "in-game",
  "discord-outreach",
  "directory",
  "web-forum",
]);

const RawSurfaceSchema = z.strictObject({
  code: z.string(),
  url: z.string(),
  category: SurfaceCategorySchema,
  description: z.string().min(1),
});

const Snowflake = z.string().regex(/^\d{17,20}$/);
const RawRegistrySchema = z.strictObject({
  version: z.literal(1),
  guildId: Snowflake,
  defaultChannelId: Snowflake,
  announcementsChannelId: Snowflake,
  legacy: z.strictObject({
    code: z.string().regex(/^[a-z0-9-]+$/i),
    url: z.string().startsWith("https://discord.gg/"),
    note: z.string().min(1),
  }),
  surfaces: z.record(z.string().regex(/^[a-z0-9-]+$/), RawSurfaceSchema),
});

type RawRegistry = z.infer<typeof RawRegistrySchema>;

const CreatedInviteSchema = z.object({
  code: z.string().regex(/^[a-z0-9-]+$/i),
  expires_at: z.string().nullable(),
});

const PublicInviteSchema = z.object({
  code: z.string(),
  expires_at: z.string().nullable(),
  guild: z.object({ id: z.string(), name: z.string() }),
  channel: z.object({ id: z.string(), name: z.string() }),
});

const GuildInviteSchema = z.object({
  code: z.string(),
  uses: z.number().int().nonnegative(),
  max_age: z.number().int().nonnegative(),
  max_uses: z.number().int().nonnegative(),
  channel: z.object({ id: z.string(), name: z.string() }).optional(),
  inviter: z.object({ username: z.string() }).optional(),
});

const RateLimitSchema = z.object({
  retry_after: z.number().nonnegative(),
});

const packageRoot = path.resolve(import.meta.dir, "..");
const registryPath = path.join(
  packageRoot,
  "promotion",
  "discord-invites.json",
);

async function readRegistry(): Promise<RawRegistry> {
  return RawRegistrySchema.parse(await Bun.file(registryPath).json());
}

async function resolveBotToken(): Promise<string> {
  const fromEnv = Bun.env["DISCORD_BOT_TOKEN"]?.trim();
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  const result = await Bun.$`op read ${BOT_OP_REF}`.quiet().nothrow();
  if (result.exitCode !== 0) {
    throw new Error(
      `Could not read Discord bot token from 1Password (${BOT_OP_REF}). Wrap with scripts/onepassword/with-service-account.sh or export DISCORD_BOT_TOKEN.`,
    );
  }
  const token = result.text().trim();
  if (token === "") throw new Error("Resolved DISCORD_BOT_TOKEN is empty");
  return token;
}

async function discordFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const response = await fetch(url, init);
    if (response.status !== 429) return response;
    const retryHeader = response.headers.get("retry-after");
    let waitSeconds = retryHeader === null ? 1 : Number(retryHeader);
    if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) {
      const parsed = RateLimitSchema.safeParse(await response.json());
      waitSeconds = parsed.success ? parsed.data.retry_after : 1;
    }
    await Bun.sleep(Math.ceil((waitSeconds + 0.25) * 1000));
  }
  throw new Error(`Discord API rate-limited repeatedly for ${url}`);
}

async function syncInvites(): Promise<void> {
  const registry = await readRegistry();
  const missing = Object.entries(registry.surfaces).filter(
    ([, surface]) => surface.code === "",
  );
  if (missing.length === 0) {
    printLine("All surfaces already have minted invite codes.");
    return;
  }
  const token = await resolveBotToken();
  const usedCodes = new Set<string>([
    registry.legacy.code,
    ...Object.values(registry.surfaces)
      .map((surface) => surface.code)
      .filter((code) => code !== ""),
  ]);
  for (const [key, surface] of missing) {
    const response = await discordFetch(
      `${DISCORD_API}/channels/${registry.defaultChannelId}/invites`,
      {
        method: "POST",
        headers: {
          Authorization: `Bot ${token}`,
          "Content-Type": "application/json",
          "X-Audit-Log-Reason": `Mint permanent tracking invite for ${key}`,
        },
        body: JSON.stringify({
          max_age: 0,
          max_uses: 0,
          temporary: false,
          unique: true,
        }),
      },
    );
    if (!response.ok) {
      throw new Error(
        `Failed to mint invite for ${key}: HTTP ${String(response.status)} ${await response.text()}`,
      );
    }
    const created = CreatedInviteSchema.parse(await response.json());
    if (created.expires_at !== null) {
      throw new Error(
        `Minted invite ${created.code} for ${key} has unexpected expiry ${created.expires_at}`,
      );
    }
    if (usedCodes.has(created.code)) {
      throw new Error(
        `Discord returned duplicate invite code ${created.code} for ${key}`,
      );
    }
    usedCodes.add(created.code);
    surface.code = created.code;
    surface.url = `https://discord.gg/${created.code}`;
    printLine(`minted ${key} -> ${surface.url}`);
    // Save after every mint so an interrupted run never orphans codes.
    await Bun.write(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
    await Bun.sleep(400);
  }
  printLine(`Minted ${String(missing.length)} permanent surface invites.`);
}

async function checkSingleInvite(
  registry: RawRegistry,
  entry: readonly [string, string, string],
  seen: Set<string>,
): Promise<string[]> {
  const [key, code, url] = entry;
  if (code === "" || url !== `https://discord.gg/${code}`) {
    return [`${key}: invalid or unminted code/url`];
  }
  if (seen.has(code)) {
    return [`${key}: duplicate invite code ${code}`];
  }
  seen.add(code);
  const response = await discordFetch(`${DISCORD_API}/invites/${code}`);
  if (!response.ok) {
    return [
      `${key} (${code}): HTTP ${String(response.status)} from Discord API`,
    ];
  }
  const invite = PublicInviteSchema.parse(await response.json());
  const errors: string[] = [];
  if (invite.guild.id !== registry.guildId) {
    errors.push(
      `${key} (${code}): guild ${invite.guild.id} != ${registry.guildId}`,
    );
  }
  if (invite.channel.id !== registry.defaultChannelId) {
    errors.push(
      `${key} (${code}): channel ${invite.channel.id} != ${registry.defaultChannelId}`,
    );
  }
  if (invite.expires_at !== null) {
    errors.push(
      `${key} (${code}): expected permanent invite, got expires_at=${invite.expires_at}`,
    );
  }
  printLine(
    `OK  ${key.padEnd(28)} ${url}  (#${invite.channel.name}, permanent)`,
  );
  return errors;
}

async function checkInvites(): Promise<void> {
  const registry = await readRegistry();
  const entries: readonly (readonly [string, string, string])[] = [
    ["legacy", registry.legacy.code, registry.legacy.url],
    ...Object.entries(registry.surfaces).map(
      ([key, surface]) => [key, surface.code, surface.url] as const,
    ),
  ];
  const seen = new Set<string>();
  const failures: string[] = [];
  for (const entry of entries) {
    failures.push(...(await checkSingleInvite(registry, entry, seen)));
    await Bun.sleep(150);
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exitCode = 1;
    return;
  }
  printLine(
    `Verified ${String(entries.length)} permanent invites on guild ${registry.guildId}.`,
  );
}

async function reportInvites(asJson: boolean): Promise<void> {
  const registry = await readRegistry();
  const token = await resolveBotToken();
  const headers = { Authorization: `Bot ${token}` };
  let response = await discordFetch(
    `${DISCORD_API}/guilds/${registry.guildId}/invites`,
    { headers },
  );
  let scope = "guild";
  if (response.status === 403) {
    response = await discordFetch(
      `${DISCORD_API}/channels/${registry.defaultChannelId}/invites`,
      { headers },
    );
    scope = "channel";
  }
  if (!response.ok) {
    throw new Error(
      `Cannot read invite usage counts (HTTP ${String(response.status)}): grant the Minecraft bot "Manage Channels" on #general or "Manage Server", or inspect Server Settings -> Invites in Discord.`,
    );
  }
  const liveInvites = z.array(GuildInviteSchema).parse(await response.json());
  const byCode = new Map<
    string,
    { surface: string; category: string; description: string }
  >([
    [
      registry.legacy.code,
      {
        surface: "legacy",
        category: "legacy",
        description: registry.legacy.note,
      },
    ],
    ...Object.entries(registry.surfaces).map(
      ([key, surface]) =>
        [
          surface.code,
          {
            surface: key,
            category: surface.category,
            description: surface.description,
          },
        ] as const,
    ),
  ]);
  const rows = liveInvites
    .map((invite) => {
      const meta = byCode.get(invite.code);
      return {
        surface: meta?.surface ?? "untracked",
        category: meta?.category ?? "external",
        code: invite.code,
        uses: invite.uses,
        channel: invite.channel?.name ?? "",
        inviter: invite.inviter?.username ?? "",
        description: meta?.description ?? "",
      };
    })
    .sort((left, right) => right.uses - left.uses);
  if (asJson) {
    printLine(
      JSON.stringify({ scope, guildId: registry.guildId, rows }, null, 2),
    );
    return;
  }
  printLine(`| Surface | Category | Code | Uses | Inviter |`);
  printLine(`| --- | --- | --- | ---: | --- |`);
  for (const row of rows) {
    printLine(
      `| ${row.surface} | ${row.category} | \`${row.code}\` | ${String(row.uses)} | ${row.inviter} |`,
    );
  }
}

if (import.meta.main) {
  const command = process.argv[2] ?? "";
  switch (command) {
    case "sync": {
      await syncInvites();
      break;
    }
    case "check": {
      await checkInvites();
      break;
    }
    case "report": {
      await reportInvites(process.argv.includes("--json"));
      break;
    }
    default: {
      console.error(
        "Usage: bun scripts/discord-invites.ts <check|sync|report [--json]>",
      );
      process.exitCode = 1;
      break;
    }
  }
}
