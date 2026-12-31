/**
 * Reads the game server's arena files for the floor plans, bosses, vaults and
 * classes. The result is committed (`shared/next/games/arenas.json`) because
 * the Stats image doesn't carry `the-storm`. A shape it doesn't know is an
 * error, not something to skip.
 */
import { z } from "zod";
import {
  ArenaCatalogSchema,
  type ArenaCatalog,
  type MarkerKind,
  type PlanZone,
  type SurvivalArena,
  type SurvivalArenaId,
} from "@shepherdjerred/storm-stats/shared/next/games/arena-schema.ts";
import { SERVER_FILES } from "./catalog-source.ts";

export const ARENAS_FILE = new URL(
  "../../../shared/next/games/arenas.json",
  import.meta.url,
);
/** The XP each survival class asks for is in the plugin, not its settings. */
export const SURVIVAL_CLASS_FILE = new URL(
  "../../../../../the-storm/plugin/modules/arena/src/main/java/com/shepherdjerred/thestorm/arena/domain/survival/SurvivalClass.java",
  import.meta.url,
);

const block = z.object({
  x: z.number().int(),
  y: z.number().int(),
  z: z.number().int(),
});
const id = z.string().regex(/^[a-z][a-z0-9_-]*$/u);
const name = z.string().min(1);

const ZoneFileSchema = z.strictObject({
  id,
  name,
  emeralds: z.number().int().nonnegative(),
  areas: z.array(z.strictObject({ min: block, max: block })).min(1),
  requires: z.array(id),
  entrance: z.unknown(),
  spawns: z.unknown(),
  safePoints: z.unknown(),
  purchaseSigns: z.unknown(),
  gate: z.unknown(),
  stations: z.unknown(),
  resources: z.unknown(),
  defenses: z.unknown(),
});

const MACHINE_MARKERS = {
  FOOD: "food",
  POWER: "power",
  RUNEFORGE: "runeforge",
  STONEWARD: "perk",
  GALESTRIDE: "perk",
  EMBERWEAVE: "perk",
  SOULBOND: "perk",
  // The box moves between its sites, which are listed on their own.
  MYSTERY_BOX: null,
} as const satisfies Record<string, MarkerKind | null>;
const MachineSchema = z.enum([
  "FOOD",
  "POWER",
  "RUNEFORGE",
  "STONEWARD",
  "GALESTRIDE",
  "EMBERWEAVE",
  "SOULBOND",
  "MYSTERY_BOX",
]);

const SurvivalFileSchema = z.strictObject({
  enabled: z.boolean(),
  entityCap: z.unknown(),
  lobbyGuide: z.unknown(),
  lobbyArea: z.unknown(),
  /** A separate island the plane flies to; it is not part of the floor plan. */
  expedition: z.object({ area: z.object({ min: block, max: block }) }),
  planeWorkbench: z.unknown(),
  bossObjective: z.unknown(),
  routes: z.unknown(),
  arena: z.object({
    id: z.enum(["settlement", "rustworks"]),
    name,
    maxPlayers: z.number().int().positive(),
  }),
  zones: z.array(ZoneFileSchema).min(1),
  machines: z.array(
    z.strictObject({
      type: MachineSchema,
      block,
      interactions: z.unknown(),
    }),
  ),
  planeParts: z.array(z.strictObject({ id, name, block })),
  boxSites: z.array(
    z.strictObject({ id, zone: id, block, beacon: z.unknown() }),
  ),
});
/** Only the Settlement's file carries the classes, which both arenas share. */
const ClassSchema = z.strictObject({
  role: z.string().regex(/^[A-Z]+$/u),
  passive: name,
  ability: name,
  specializations: z.unknown(),
});
const SettlementFileSchema = SurvivalFileSchema.extend({
  recipes: z.unknown(),
  classes: z.array(ClassSchema).min(1),
  legendaries: z.unknown(),
});
type SurvivalFile = z.infer<typeof SurvivalFileSchema>;
type ZoneFile = SurvivalFile["zones"][number];
type Area = ZoneFile["areas"][number];
type Block = z.infer<typeof block>;

function overlaps(a: Area, b: Area): boolean {
  return (
    a.min.x <= b.max.x &&
    b.min.x <= a.max.x &&
    a.min.z <= b.max.z &&
    b.min.z <= a.max.z
  );
}

function planZones(zones: readonly ZoneFile[]): PlanZone[] {
  const all = zones.flatMap((zone) => zone.areas);
  return zones.map((zone) => ({
    id: zone.id,
    name: zone.name,
    emeralds: zone.emeralds,
    areas: zone.areas.map((area) => ({
      x: area.min.x,
      z: area.min.z,
      width: area.max.x - area.min.x + 1,
      depth: area.max.z - area.min.z + 1,
      below: all.some(
        (other) => other.min.y > area.max.y && overlaps(area, other),
      ),
    })),
  }));
}

function inside(at: Block, { min, max }: { min: Block; max: Block }): boolean {
  return (
    at.x >= min.x &&
    at.x <= max.x &&
    at.y >= min.y &&
    at.y <= max.y &&
    at.z >= min.z &&
    at.z <= max.z
  );
}

/** The district a block is in; a block outside them all is a mistake. */
function zoneOf(zones: readonly ZoneFile[], at: Block): string {
  const zone = zones.find(({ areas }) =>
    areas.some((area) => inside(at, area)),
  );
  if (zone === undefined) {
    throw new Error(
      `No district holds the block at ${String(at.x)}, ${String(at.y)}, ${String(at.z)}`,
    );
  }
  return zone.id;
}

function survivalArena(
  expected: SurvivalArenaId,
  file: SurvivalFile,
): SurvivalArena {
  if (file.arena.id !== expected) {
    throw new Error(`Expected the arena "${expected}", not "${file.arena.id}"`);
  }
  const marker = (kind: MarkerKind, at: Block, zone?: string) => ({
    kind,
    zone: zone ?? zoneOf(file.zones, at),
    x: at.x,
    z: at.z,
  });
  return {
    id: expected,
    name: file.arena.name,
    maxPlayers: file.arena.maxPlayers,
    zones: planZones(file.zones),
    markers: [
      ...file.boxSites.map((site) => marker("box", site.block, site.zone)),
      ...file.machines.flatMap((machine) => {
        const kind = MACHINE_MARKERS[machine.type];
        return kind === null || inside(machine.block, file.expedition.area)
          ? []
          : [marker(kind, machine.block)];
      }),
      ...file.planeParts.map((part) => marker("part", part.block)),
    ],
  };
}

const titled = (word: string) =>
  `${word.slice(0, 1).toUpperCase()}${word.slice(1).toLowerCase()}`;

/** `NAME(500),` lines of the plugin's class enum. */
export function parseClassXp(java: string): Map<string, number> {
  const body = /enum SurvivalClass \{(?<values>[^;]+);/u.exec(java)?.groups?.[
    "values"
  ];
  if (body === undefined) throw new Error("No survival classes in the plugin");
  return new Map(
    body.split(",").map((entry) => {
      const found = /^\s*(?<role>[A-Z]+)\((?<xp>\d+)\)\s*$/u.exec(entry);
      const role = found?.groups?.["role"];
      if (role === undefined) {
        throw new Error(`Unknown survival class line: ${entry.trim()}`);
      }
      return [role, Number(found?.groups?.["xp"])];
    }),
  );
}

export function parseSurvival(files: {
  readonly settlement: string;
  readonly rustworks: string;
  readonly classXp: string;
}): Pick<ArenaCatalog, "survival" | "survivalClasses"> {
  const settlement = SettlementFileSchema.parse(
    Bun.YAML.parse(files.settlement),
  );
  const rustworks = SurvivalFileSchema.parse(Bun.YAML.parse(files.rustworks));
  const xp = parseClassXp(files.classXp);
  return {
    survivalClasses: settlement.classes.map(({ role, ability }) => {
      const unlocksAt = xp.get(role);
      if (unlocksAt === undefined) {
        throw new Error(`The plugin has no XP for the class "${role}"`);
      }
      return {
        id: role.toLowerCase(),
        name: titled(role),
        ability,
        unlocksAt,
      };
    }),
    survival: [
      survivalArena("settlement", settlement),
      survivalArena("rustworks", rustworks),
    ],
  };
}

const ColosseumFileSchema = z.object({
  id: z.literal("colosseum"),
  name,
  maxPlayers: z.number().int().positive(),
});
const WavesFileSchema = z.object({
  bosses: z.record(id, z.object({ name })),
  waves: z
    .array(
      z.object({
        from: z.number().int().positive(),
        boss: id.nullable(),
      }),
    )
    .min(1),
});
const VaultFileSchema = z.object({
  rewards: z.object({
    vault: z.object({
      milestones: z
        .array(
          z.strictObject({
            wave: z.number().int().positive(),
            crystals: z.number().int().nonnegative(),
          }),
        )
        .min(1),
    }),
  }),
});
const ClassesFileSchema = z.object({
  classes: z.record(id, z.object({ name })),
});

export function parseColosseum(files: {
  readonly arena: string;
  readonly waves: string;
  readonly rewards: string;
  readonly classes: string;
}): ArenaCatalog["colosseum"] {
  const arena = ColosseumFileSchema.parse(Bun.YAML.parse(files.arena));
  const { bosses, waves } = WavesFileSchema.parse(Bun.YAML.parse(files.waves));
  return {
    name: arena.name,
    maxPlayers: arena.maxPlayers,
    bosses: waves.flatMap(({ from, boss }) => {
      if (boss === null) return [];
      const found = bosses[boss];
      if (found === undefined) {
        throw new Error(`Wave ${String(from)} names an unknown boss "${boss}"`);
      }
      return [{ wave: from, name: found.name }];
    }),
    vaults: VaultFileSchema.parse(Bun.YAML.parse(files.rewards)).rewards.vault
      .milestones,
    classes: Object.entries(
      ClassesFileSchema.parse(Bun.YAML.parse(files.classes)).classes,
    ).map(([key, value]) => ({ id: key, name: value.name })),
  };
}

const readServerFile = (file: string) =>
  Bun.file(new URL(file, SERVER_FILES)).text();

export async function buildArenaCatalog(): Promise<ArenaCatalog> {
  return ArenaCatalogSchema.parse({
    colosseum: parseColosseum({
      arena: await readServerFile("arena/arenas/colosseum.yml"),
      waves: await readServerFile("arena/waves.yml"),
      rewards: await readServerFile("arena.yml"),
      classes: await readServerFile("arena/classes.yml"),
    }),
    ...parseSurvival({
      settlement: await readServerFile("arena/survival.yml"),
      rustworks: await readServerFile("arena/rustworks.yml"),
      classXp: await Bun.file(SURVIVAL_CLASS_FILE).text(),
    }),
  });
}
