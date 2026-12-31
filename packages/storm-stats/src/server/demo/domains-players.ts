import { STORM_SKILLS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  ADVANCEMENT_TABS,
  type PlayerArenaDetailSnapshot,
  type PlayerProgressionSnapshot,
  type PlayerRwfDetailSnapshot,
  type PlayerVanillaStats,
  type PlayerWorldExtras,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { DEMO_RWF_BOT_SPECS } from "./domains-catalog.ts";

export const DEMO_RWF_KITS = [
  "Trooper",
  "Sniper",
  "Medic",
  "Pyro",
  "Heavy",
  "Scout",
  "Demoman",
  "Engineer",
  "Spy",
  "Juggernaut",
  "Valkyrie",
  "Frostbite",
  "Venom",
  "Berserker",
  "Ghost",
  "Guardian",
  "Reaper",
  "Ranger",
  "Technician",
  "Alchemist",
  "Templar",
  "Vanguard",
  "Assassin",
  "Stormcaller",
] as const;

export const DEMO_SPELLS = [
  "fireball",
  "frost_bolt",
  "blink",
  "heal_pulse",
  "chain_lightning",
  "wind_gust",
  "earth_spike",
  "arcane_shield",
  "meteor_strike",
  "shadow_step",
  "solar_flare",
  "ice_wall",
  "mana_surge",
  "thunder_clap",
  "vine_snare",
  "water_jet",
  "gravity_well",
  "phase_shift",
  "flame_nova",
  "blizzard",
  "spirit_mend",
  "storm_call",
  "magma_orb",
  "gale_slash",
  "aegis_ward",
  "starfall",
  "void_rift",
  "sunbeam",
  "tremor",
  "mist_veil",
  "spark_dash",
  "chrono_anchor",
] as const;

export const ARENA_CLASSES = [
  "Knight",
  "Ranger",
  "Paladin",
  "Pyromancer",
  "Berserker",
] as const;

export type DemoPlayerRef = {
  readonly index: number;
  readonly uuid: string;
  readonly name: string;
  readonly mult: number;
  readonly primaryTrack: string | null;
  readonly highestTrackLevel: number;
  readonly skills: Readonly<Record<string, number>>;
  readonly rwfMatches: number;
  readonly rwfWins: number;
  readonly rwfKills: number;
  readonly rwfDeaths: number;
};

function buildDemoAdvancements(
  ref: DemoPlayerRef,
  rand: () => number,
): {
  readonly stormCount: number;
  readonly vanillaCount: number;
  readonly byTab: Record<string, number>;
} {
  const byTab: Record<string, number> = {};
  let stormCount = 0;
  let vanillaCount = 0;
  for (const tab of ADVANCEMENT_TABS) {
    const cap = tab === "vanilla" ? 72 : 16;
    const unlocked =
      ref.index === 28
        ? tab === "vanilla"
          ? 2
          : 1
        : Math.min(
            cap,
            Math.max(1, Math.round((2 + rand() * (cap / 4)) * ref.mult)),
          );
    byTab[tab] = unlocked;
    if (tab === "vanilla") {
      vanillaCount = unlocked;
    } else {
      stormCount += unlocked;
    }
  }
  return { stormCount, vanillaCount, byTab };
}

export function buildDemoPlayerProgression(
  ref: DemoPlayerRef,
  rand: () => number,
): PlayerProgressionSnapshot {
  const skillXp: Record<string, number> = {};
  for (const skill of STORM_SKILLS) {
    const level = ref.skills[skill] ?? 1;
    skillXp[skill] = level * Math.round(620 + rand() * 480);
  }

  const spellCastBreakdown: Record<string, number> = {};
  const unlockedCount =
    ref.index === 28
      ? 1
      : Math.min(
          DEMO_SPELLS.length,
          Math.max(2, Math.round((4 + rand() * 7) * ref.mult)),
        );
  let spellCastsTotal = 0;
  for (let i = 0; i < unlockedCount; i += 1) {
    const spell =
      DEMO_SPELLS[(ref.index * 3 + i) % DEMO_SPELLS.length] ?? "fireball";
    const casts = Math.round((8 + rand() * 45) * ref.mult);
    spellCastBreakdown[spell] = casts;
    spellCastsTotal += casts;
  }

  const adv = buildDemoAdvancements(ref, rand);

  return {
    skillXp,
    primaryTrack: ref.primaryTrack,
    highestStormTier:
      ref.index === 28
        ? 0
        : Math.min(5, Math.max(1, Math.round(ref.mult + rand()))),
    discordLinked: ref.mult >= 1.2 || rand() < 0.4,
    pvpOptIn: ref.index % 3 !== 0,
    questPoints: Math.round((25 + rand() * 140) * ref.mult),
    questCollections: Math.min(18, Math.round((1 + rand() * 4) * ref.mult)),
    questReputations: {
      frontier_guild: Math.round((50 + rand() * 200) * ref.mult),
      arcane_circle: Math.round((30 + rand() * 160) * ref.mult),
      colosseum_wardens: Math.round((20 + rand() * 120) * ref.mult),
    },
    dailyBountiesCompleted: Math.round((3 + rand() * 18) * ref.mult),
    weeklyBountiesCompleted: Math.round((1 + rand() * 7) * ref.mult),
    spellCastsTotal,
    spellsUnlocked: unlockedCount,
    spellFociCount: Math.min(8, Math.max(0, Math.round(unlockedCount / 4))),
    spellCastBreakdown,
    advancementsStormCount: adv.stormCount,
    advancementsVanillaCount: adv.vanillaCount,
    advancementsByTab: adv.byTab,
    highestMobLevelSlain:
      ref.index === 28
        ? 8
        : Math.min(100, Math.round(18 + ref.mult * 17 + rand() * 14)),
  };
}

export function buildDemoPlayerRwfDetail(
  ref: DemoPlayerRef,
  rand: () => number,
): PlayerRwfDetailSnapshot | null {
  if (ref.rwfMatches <= 0) {
    return null;
  }
  const kitsOwned = Math.min(
    DEMO_RWF_KITS.length,
    Math.max(2, Math.round(3 + ref.rwfMatches / 3)),
  );
  const kitStats = Array.from({ length: Math.min(6, kitsOwned) }, (_, idx) => {
    const kit =
      DEMO_RWF_KITS[(ref.index * 5 + idx) % DEMO_RWF_KITS.length] ?? "Trooper";
    const matches = Math.max(
      1,
      Math.round(ref.rwfMatches / Math.min(6, kitsOwned)),
    );
    const wins = Math.min(matches, Math.round(matches * (0.4 + rand() * 0.35)));
    return {
      kit,
      matches,
      wins,
      losses: Math.max(0, matches - wins),
      kills: matches * Math.round(2 + rand() * 4),
      assists: matches * Math.round(1 + rand() * 3),
      deaths: matches * Math.round(1 + rand() * 3),
      bestStreak: Math.max(1, Math.round(2 + rand() * 7)),
      timeMs: matches * Math.round(280_000 + rand() * 140_000),
    };
  });

  const topBonds = DEMO_RWF_BOT_SPECS.slice(0, 3).map((bot, idx) => {
    const together = Math.max(
      1,
      Math.round((ref.rwfMatches / 4) * (1 - idx * 0.2)),
    );
    return {
      personalityId: bot.personalityId,
      botName: bot.displayName,
      level: Math.min(10, Math.max(1, Math.round(1 + together / 3))),
      points: together * Math.round(45 + rand() * 30),
      matchesTogether: together,
      winsTogether: Math.min(together, Math.round(together * 0.62)),
      matchesAgainst: Math.max(0, Math.round(together * 0.5)),
      clutchSaves: Math.round(together * 0.35),
      coObjectives: Math.round(together * 0.6),
    };
  });

  const shotsFired = ref.rwfMatches * Math.round(38 + rand() * 44);
  const shotsHit = Math.round(shotsFired * (0.28 + rand() * 0.26));

  return {
    assists: Math.round(ref.rwfKills * (0.35 + rand() * 0.3)),
    suicides: Math.floor(rand() * 3),
    winStreak: Math.min(ref.rwfWins, Math.floor(rand() * 5)),
    bestWinStreak: Math.min(
      ref.rwfWins,
      Math.max(1, Math.round(2 + rand() * 6)),
    ),
    bestKillstreak: Math.max(2, Math.round(3 + rand() * 9)),
    timeMs: ref.rwfMatches * Math.round(320_000 + rand() * 110_000),
    steaks: ref.rwfMatches * Math.round(2 + rand() * 4),
    arms: Math.round(ref.rwfMatches * (0.35 + rand() * 0.45)),
    defuses: Math.round(ref.rwfMatches * (0.18 + rand() * 0.25)),
    explosions: Math.round(ref.rwfMatches * (0.15 + rand() * 0.25)),
    damageDealt: Math.round(ref.rwfKills * (24 + rand() * 14) * 10) / 10,
    shotsFired,
    shotsHit,
    kitsOwned,
    kitStats,
    topBonds,
  };
}

export function buildDemoPlayerArenaDetail(
  ref: DemoPlayerRef,
  rand: () => number,
): PlayerArenaDetailSnapshot | null {
  if (ref.index === 28) {
    return null;
  }
  const runs = Math.max(1, Math.round((2 + rand() * 9) * ref.mult));
  const victories = Math.min(runs, Math.round(runs * (0.35 + rand() * 0.4)));
  return {
    runs,
    victories,
    vaultsClaimed: Math.round(runs * (0.6 + rand() * 0.8)),
    favoriteClass: ARENA_CLASSES[ref.index % ARENA_CLASSES.length] ?? "Knight",
    survivalProgress: [
      {
        arenaId: "frost_gauntlet",
        runs: Math.max(1, Math.round(runs * 0.6)),
        xp: Math.round((180 + rand() * 640) * ref.mult),
        bestEvent: `round_${String(Math.max(1, Math.round(6 * ref.mult)))}`,
      },
      {
        arenaId: "nether_crucible",
        runs: Math.max(0, Math.round(runs * 0.4)),
        xp: Math.round((120 + rand() * 520) * ref.mult),
        bestEvent: `round_${String(Math.max(1, Math.round(4 * ref.mult)))}`,
      },
    ],
  };
}

export function buildDemoPlayerVanillaStats(
  ref: DemoPlayerRef,
  rand: () => number,
): PlayerVanillaStats {
  // OneLookTourist (#28) barely touched the world in the demo journey.
  const tourist = ref.index === 28;
  const blocksMined = tourist
    ? Math.round(rand() * 12)
    : Math.round((1400 + rand() * 18_500) * ref.mult);
  const oresMined = Math.round(blocksMined * (0.09 + rand() * 0.08));
  const placedRatio = 0.65 + rand() * 0.4;
  return {
    blocksMined,
    oresMined,
    blocksPlaced: tourist ? 0 : Math.round(blocksMined * placedRatio),
    itemsCrafted: Math.round((450 + rand() * 3800) * ref.mult),
    distanceWalkCm: Math.round((2_800_000 + rand() * 12_000_000) * ref.mult),
    distanceSprintCm: Math.round((1_900_000 + rand() * 9_500_000) * ref.mult),
    distanceBoatCm: Math.round((400_000 + rand() * 4_500_000) * ref.mult),
    distanceElytraCm: Math.round((1_200_000 + rand() * 16_000_000) * ref.mult),
    distanceHorseCm: Math.round((250_000 + rand() * 2_400_000) * ref.mult),
    damageDealt: Math.round((4200 + rand() * 26_000) * ref.mult),
    damageTaken: Math.round((1800 + rand() * 11_000) * ref.mult),
    damageBlocked: Math.round((600 + rand() * 4200) * ref.mult),
    timeSinceDeathTicks: Math.round((36_000 + rand() * 1_650_000) * ref.mult),
    mobKillsVanilla: Math.round((120 + rand() * 1100) * ref.mult),
    bossesSlain: {
      ender_dragon: ref.mult >= 2.4 ? Math.max(1, Math.round(rand() * 4)) : 0,
      wither: ref.mult >= 1.2 ? Math.round(rand() * 5) : 0,
      warden: ref.mult >= 2.4 ? Math.round(rand() * 3) : 0,
      elder_guardian: Math.round(rand() * 4 * (ref.mult / 2)),
    },
    raidsWon: Math.round(rand() * 6 * ref.mult),
    fishCaught: Math.round((15 + rand() * 220) * ref.mult),
    animalsBred: Math.round((20 + rand() * 180) * ref.mult),
    villagerTrades: Math.round((35 + rand() * 420) * ref.mult),
    chestsOpened: Math.round((80 + rand() * 680) * ref.mult),
    playTicks: Math.round((120_000 + rand() * 900_000) * ref.mult),
  };
}

export function buildDemoPlayerWorldExtras(
  ref: DemoPlayerRef,
  rand: () => number,
): PlayerWorldExtras {
  const gravesCreated = Math.round((2 + rand() * 12) * ref.mult);
  const gravesRecovered = Math.min(
    gravesCreated,
    Math.round(gravesCreated * (0.72 + rand() * 0.25)),
  );
  return {
    // OneLookTourist (#28) never set a home in the demo journey.
    homesCount:
      ref.index === 28
        ? 0
        : Math.min(12, Math.max(1, Math.round(1 + ref.mult * 1.6))),
    gravesCreated,
    gravesRecovered,
    gravesExpired: Math.max(0, gravesCreated - gravesRecovered),
    depositBanksCount: Math.max(1, Math.round(ref.mult)),
    chestShopsOwned:
      ref.mult >= 2.4 ? Math.round(2 + rand() * 8) : Math.floor(rand() * 2),
    marketParcelsOwned: ref.mult >= 2.4 ? Math.round(rand() * 3) : 0,
    stargateCount: ref.mult >= 2.4 ? Math.round(1 + rand() * 3) : 0,
  };
}
