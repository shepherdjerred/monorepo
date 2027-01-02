#!/usr/bin/env bun
/**
 * Regenerates the `returning` module's bundled legacy (OG) roster from the
 * player files in every published world archive, joins old forum names and
 * fails unless every player the repository's recovered legacy data names is
 * on it.
 *
 *   bun scripts/legacy-roster/generate.ts --archives <cache-dir> [--date YYYY-MM-DD]
 *
 * `<cache-dir>` holds `<world-id>.zip`; a missing ZIP is downloaded from its
 * published URL. Every ZIP must match its published SHA-256. Nothing is
 * extracted: player files are read through each ZIP's central directory.
 */
import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  parsePlayerFile,
  playerFileId,
  type PlayerFile,
} from "./player-data.ts";
import { EXCLUSIONS, NAME_CORRECTIONS } from "./manual-evidence.ts";
import {
  buildRoster,
  chronological,
  crossCheck,
  renderCsv,
  type ArchivePlayers,
} from "./roster.ts";
import {
  forumIdentities,
  PATHS,
  publishedWorlds,
  repoPath,
  requiredPlayers,
  type PublishedWorld,
} from "./sources.ts";
import { members, read } from "./zip-archive.ts";

/**
 * Bukkit keeps player files only in the primary world of each server: the
 * main maps, the creative server and the Asterism event server. The Skylands
 * archives are secondary worlds of the main servers and Kargeth (2012)
 * predates per-UUID player files, so those ZIPs must hold none.
 */
const PLAYER_DATA_ARCHIVES = new Set([
  "main-map1-2015-07-09",
  "main-map2-2016-01-10",
  "creative-2016-01-10",
  "asterism-2016-02",
]);

/** The Storm's revival; a legacy player's archived data predates it. */
const REVIVAL = "2026-01-01";

async function sha256(file: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(file).stream()) {
    hasher.update(chunk);
  }
  return hasher.digest("hex");
}

async function fetchArchive(
  world: PublishedWorld,
  file: string,
): Promise<void> {
  if (await Bun.file(file).exists()) {
    return;
  }
  console.error(`Downloading ${world.id} (${String(world.bytes)} bytes)`);
  const response = await fetch(world.download, {
    headers: { "User-Agent": "StormLegacyRoster/1.0" },
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) {
    throw new Error(`${world.download}: HTTP ${String(response.status)}`);
  }
  const partial = `${file}.part`;
  await Bun.write(partial, response);
  await rename(partial, file);
}

async function archivePlayers(
  world: PublishedWorld,
  cache: string,
): Promise<ArchivePlayers> {
  const file = path.join(cache, `${world.id}.zip`);
  await fetchArchive(world, file);
  const actual = await sha256(file);
  if (actual !== world.sha256) {
    throw new Error(
      `${file}: SHA-256 ${actual} is not the published ${world.sha256}`,
    );
  }
  const players: PlayerFile[] = [];
  for (const member of await members(file)) {
    if (playerFileId(member.name) !== undefined) {
      players.push(parsePlayerFile(member.name, await read(file, member)));
    }
  }
  const expected = PLAYER_DATA_ARCHIVES.has(world.id);
  if (expected !== players.length > 0) {
    throw new Error(
      `${world.id} holds ${String(players.length)} player files; expected ${expected ? "some" : "none"}`,
    );
  }
  // "Legacy" means played before the 2026 revival. Archive dates are server
  // local time, so first-join times (UTC) may run a few hours past them.
  if (world.date >= REVIVAL) {
    throw new Error(
      `${world.id} is dated ${world.date}, not before the ${REVIVAL} revival`,
    );
  }
  for (const player of players) {
    if (
      player.firstPlayed !== undefined &&
      player.firstPlayed.toISOString() >= REVIVAL
    ) {
      throw new Error(
        `${world.id}: ${player.uuid} first played after the revival`,
      );
    }
  }
  console.error(`${world.id}: ${String(players.length)} player files`);
  return {
    archive: { id: world.id, date: world.date, sha256: world.sha256 },
    players,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { archives: { type: "string" }, date: { type: "string" } },
    strict: true,
  });
  if (values.archives === undefined) {
    throw new Error(
      "usage: generate.ts --archives <cache-dir> [--date YYYY-MM-DD]",
    );
  }
  const date = values.date ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
    throw new Error(`--date ${date} is not YYYY-MM-DD`);
  }
  const cache = path.resolve(values.archives);
  await mkdir(cache, { recursive: true });

  const { release, worlds } = await publishedWorlds();
  const archives: ArchivePlayers[] = [];
  for (const world of worlds) {
    archives.push(await archivePlayers(world, cache));
  }
  const roster = buildRoster(
    archives,
    await forumIdentities(),
    NAME_CORRECTIONS,
  );
  const checked = crossCheck(roster, await requiredPlayers(), EXCLUSIONS);

  const provenance = [
    "The Storm legacy (OG) roster: every account with a player file in a published world archive",
    `(release ${release}). Generated by ${repoPath(path.join(import.meta.dir, "generate.ts"))}`,
    `on ${date}; regenerate it rather than editing (see the-storm README, "Legacy roster").`,
    ...chronological(archives).map(
      ({ archive, players }) =>
        `archive ${archive.id} sha256 ${archive.sha256}: ${String(players.length)} player files`,
    ),
    "first_archive: the oldest archive holding the player's file (same-day archives order by id);",
    "name: the newest archived name.",
    `forum_name: ${repoPath(PATHS.forum)}, by Minecraft UUID, else by an exact unique archived name;`,
    "a player with several forum accounts gets the oldest (lowest original forum id).",
    ...NAME_CORRECTIONS.map(
      (correction) =>
        `name correction ${correction.uuid}: ${JSON.stringify(correction.archived)} -> ${correction.name} (${repoPath(path.join(import.meta.dir, "manual-evidence.ts"))})`,
    ),
    ...[...checked].map(
      ([source, count]) =>
        `cross-checked: all ${String(count)} distinct player UUIDs in ${source}`,
    ),
  ];
  await Bun.write(PATHS.output, renderCsv(provenance, roster));
  const withForum = roster.filter((row) => row.forumName !== undefined).length;
  console.error(
    `Wrote ${String(roster.length)} players (${String(withForum)} with a forum name) to ${repoPath(PATHS.output)}`,
  );
}

await main();
