import type { Hono } from "hono";
import { expect, test } from "vitest";
import { PlayerDirectoryResponseSchema } from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import { StaffPlayerOverlayResponseSchema } from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import {
  PLAYER_PAGE_SECTIONS,
  PlayerPageCompareSchema,
  PlayerPageHeaderSchema,
  PlayerPageOverviewSchema,
  playerPagePath,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  basePlayerSnapshot,
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import {
  findSubject,
  LAST_PLAYED_SQL,
  queryPageFighting,
  queryPageHeader,
  queryPageOverview,
  SUBJECT_SQL,
} from "./profile.ts";
import { LONGEST_SESSION_SQL, MOB_HOURS_SQL } from "./records.ts";
import { testDatabase } from "./test-visits.ts";

const NOW = new Date("2026-12-20T20:00:00.000Z");
const RECENT = "2026-12-18T20:00:00.000Z";
const EARLIER = "2026-12-01T20:00:00.000Z";
const BEFORE_RECORDS = "2026-10-01T20:00:00.000Z";

const { store, plan, send, visit, play } = testDatabase(NOW);

const find = (idOrName: string, viewer: "public" | "staff" = "public") =>
  store().read((db) => findSubject(db, idOrName, viewer));

function subject(idOrName: string) {
  const player = find(idOrName);
  if (player === null) throw new Error(`No page for ${idOrName}`);
  return player;
}

test("a page opens by name or id, also for someone long gone", () => {
  const old = play("Old_Timer", BEFORE_RECORDS);
  expect(subject("old_timer").uuid).toBe(old.uuid);
  expect(subject(old.uuid.toUpperCase()).name).toBe("Old_Timer");
  expect(find("Nobody")).toBeNull();
});

test("unnamed players have no page; excluded accounts only for staff", () => {
  const unnamed = play("Unknown player", RECENT);
  visit(OWNER_PLAYER_UUID, "Excluded", RECENT);
  expect(find(unnamed.uuid)).toBeNull();
  expect(find(unnamed.uuid, "staff")).toBeNull();
  expect(find("Excluded")).toBeNull();
  expect(find("Excluded", "staff")?.uuid).toBe(OWNER_PLAYER_UUID);
});

test("a shared name goes to whoever visited last", () => {
  play("Twin", EARLIER);
  const later = play("Twin", RECENT);
  expect(subject("twin").uuid).toBe(later.uuid);
});

test("last seen is the last session, not the last snapshot", () => {
  const away = play("Away", EARLIER);
  send({
    playerSnapshots: [
      {
        ...basePlayerSnapshot(away.uuid, NOW.toISOString()),
        playerName: "Away",
      },
    ],
  });
  const header = store().read((db) =>
    queryPageHeader(db, subject("Away"), NOW),
  );
  expect(header.lastSeenAt).toBe(EARLIER);
});

const overview = (name: string) =>
  store().read((db) => queryPageOverview(db, subject(name), NOW));

test("places count only players who still play", () => {
  play("Gone", BEFORE_RECORDS, 9);
  play("Unknown player", RECENT, 8);
  play("First", RECENT, 3);
  play("Second", RECENT, 2);
  expect(overview("Second").activeMs.place).toBe(2);
  expect(overview("First").activeMs.place).toBe(1);
  // No longer playing, so no place; and no mobs slain, so none for that.
  expect(overview("Gone").activeMs.place).toBeNull();
  expect(overview("First").mobsSlain.place).toBeNull();
  expect(overview("First").days.at(0)).toMatchObject({ day: "2026-12-18" });
});

/** A fight as the game server reports it. */
function fight({
  combatKind,
  killer = null,
  victim = null,
  world,
  occurredAt = RECENT,
}: {
  combatKind: "pvp" | "pve_kill" | "pve_death" | "env_death";
  killer?: { uuid: string; name: string } | null;
  victim?: { uuid: string; name: string } | null;
  world: "frontier" | "skylands" | "world_nether" | "world_the_end";
  occurredAt?: string;
}) {
  send({
    events: [
      {
        type: "combat_event",
        eventId: crypto.randomUUID(),
        occurredAt,
        sessionId: null,
        combatKind,
        killerUuid: killer?.uuid ?? null,
        killerName: killer?.name ?? null,
        victimUuid: victim?.uuid ?? null,
        victimName: victim?.name ?? null,
        mobType: combatKind === "pvp" ? null : "blaze",
        weapon: "bow",
        world,
        mobLevel: null,
      },
    ],
  });
}

test("a fight where a player died never says where", () => {
  const hero = play("Hero", RECENT);
  const rival = play("Rival", RECENT);
  fight({ combatKind: "pve_kill", killer: hero, world: "frontier" });
  fight({ combatKind: "pvp", killer: hero, victim: rival, world: "skylands" });
  fight({
    combatKind: "pvp",
    killer: rival,
    victim: hero,
    world: "world_the_end",
  });
  fight({ combatKind: "pve_death", victim: hero, world: "world_nether" });
  fight({ combatKind: "env_death", victim: hero, world: "world_nether" });
  const answer = store().read((db) => queryPageFighting(db, subject("Hero")));
  expect(
    answer.combat.recentCombat
      .map((row) => `${row.combatKind} ${row.world ?? "-"}`)
      .toSorted(),
  ).toEqual([
    "env_death -",
    "pve_death -",
    "pve_kill frontier",
    "pvp -",
    "pvp -",
  ]);
  expect(JSON.stringify(answer)).not.toMatch(/skylands|the_end|nether/u);
});

test("records are the best day and visit, each with its date", () => {
  const hero = play("Hero", EARLIER, 5);
  visit(hero.uuid, "Hero", RECENT, 2);
  visit(hero.uuid, "Hero", "2026-12-18T23:00:00.000Z", 4);
  // 05:00 and 09:00 UTC are either side of a Pacific midnight.
  for (const at of ["05:00", "05:30", "09:00"])
    fight({
      combatKind: "pve_kill",
      killer: hero,
      world: "frontier",
      occurredAt: `2026-12-10T${at}:00.000Z`,
    });
  expect(overview("Hero").records).toEqual([
    { kind: "longestDay", day: "2026-12-18", value: 21_600_000 },
    { kind: "longestSession", day: "2026-12-01", value: 18_000_000 },
    { kind: "mostMobsDay", day: "2026-12-09", value: 2 },
  ]);
  const hours = plan(MOB_HOURS_SQL, hero.uuid);
  expect(hours).toContain("idx_combat_killer");
  expect(plan(LONGEST_SESSION_SQL, hero.uuid)).toContain("idx_sessions_player");
});

test("a player is looked up by index", () => {
  expect(plan(SUBJECT_SQL, "aspen")).toContain("idx_players_name_lower");
  expect(plan(SUBJECT_SQL, "aspen")).not.toMatch(/SCAN (?:p|s)\b/u);
  expect(plan(LAST_PLAYED_SQL, "aspen")).toContain("idx_sessions_player");
});

/** Keys of what only staff, or only the owner, may read. */
const PRIVATE_KEYS =
  /"(?:staff|countryCode|countryName|joinAddress|joinAddresses|lastJoinAddress|bounces|bouncesCount|geolocations|clientBrands|friends|sharedMs|visits|reportCode)"/u;

/** Every answer of a player's page, without a cookie and as a signed-in owner. */
async function expectNothingPrivate(
  app: Hono,
  reads: readonly string[],
  addresses: readonly string[],
) {
  const asked = reads.flatMap((read) =>
    [{}, { Cookie: "xf_session=owner" }].map((headers) => ({ read, headers })),
  );
  for (const { read, headers } of asked) {
    const response = await app.request(read, { headers });
    expect(response.status, read).toBe(200);
    const body = await response.text();
    expect(body, read).not.toMatch(PRIVATE_KEYS);
    expect(
      addresses.filter((address) => body.includes(address)),
      read,
    ).toEqual([]);
  }
}

test("a player's page sends no staff or private records", async () => {
  const seeded = openSeededTestApps(NOW);
  seeded.setRedesignEnabled(true);
  try {
    const directory = PlayerDirectoryResponseSchema.parse(
      await requestJson(seeded.staffApp, "/api/v1/player-directory?pageSize=1"),
    );
    const uuid = directory.items[0]?.uuid ?? "";
    const overlay = StaffPlayerOverlayResponseSchema.parse(
      await requestJson(seeded.staffApp, `/api/staff/players/${uuid}`),
    );
    const addresses = overlay.joinAddresses.map((entry) => entry.joinAddress);
    expect(addresses.length).toBeGreaterThan(0);

    const reads = [
      playerPagePath(uuid),
      ...PLAYER_PAGE_SECTIONS.map((section) => playerPagePath(uuid, section)),
      `/api/v1/players/${uuid}/history`,
    ];
    await expectNothingPrivate(seeded.publicApp, reads, addresses);
    await expectNothingPrivate(seeded.staffApp, reads, addresses);

    for (const path of [
      `/api/staff/players/${uuid}`,
      `/api/staff/players/${uuid}/raw`,
      `/api/owner/social/${uuid}`,
      `/api/owner/connection/${uuid}`,
    ]) {
      const response = await seeded.publicApp.request(path, {
        headers: { Cookie: "xf_session=owner" },
      });
      expect(response.status, path).toBe(404);
    }

    PlayerPageHeaderSchema.parse(
      await requestJson(seeded.publicApp, playerPagePath(uuid)),
    );
    PlayerPageOverviewSchema.parse(
      await requestJson(seeded.publicApp, playerPagePath(uuid, "overview")),
    );
    PlayerPageCompareSchema.parse(
      await requestJson(seeded.publicApp, playerPagePath(uuid, "compare")),
    );
    const missing = await seeded.publicApp.request(playerPagePath("Nobody"));
    expect(missing.status).toBe(404);
  } finally {
    seeded.store.close();
  }
});

test("the public listener has no player page while the redesign is off", async () => {
  const seeded = openSeededTestApps(NOW);
  try {
    const response = await seeded.publicApp.request(playerPagePath("anyone"));
    expect(response.status).toBe(404);
  } finally {
    seeded.store.close();
  }
});
