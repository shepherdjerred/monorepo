#!/usr/bin/env bun
/**
 * Checks each Java flag gate's key constant against the managed flag whose
 * `source` names it in the shared inventory.
 *
 * This runs as its own Turbo task rather than inside Gradle's compileJava, so
 * the inventory, which changes with every flag anywhere in the repository, is
 * not an input of the plugin build or its test suite.
 *
 *   bun scripts/check-managed-flags.ts
 */
import path from "node:path";
import { z } from "zod";

const REMOTE = "plugin/modules";
const STORM_CATALOG = "the-storm";

type ManagedFlagGate = {
  /** The inventory flag's `source`. */
  readonly flagSource: string;
  /** Java file declaring the flag key constant. */
  readonly keyFile: string;
  /** Flag key constant name; `FLAG_KEY` unless a client evaluates several. */
  readonly keyConstant?: string;
  /** Expected production inventory default; uncommissioned gates default off. */
  readonly expectedDefault?: boolean;
  /** `variant` for a flag whose value is a string; its schema judges the value. */
  readonly type?: "variant";
};

const rwf = `${REMOTE}/snd/src/main/java/com/shepherdjerred/thestorm/snd/adapter/remote`;
const rwfbots = `${REMOTE}/sndbots/src/main/java/com/shepherdjerred/thestorm/sndbots/adapter/remote`;
const world = `${REMOTE}/world/src/main/java/com/shepherdjerred/thestorm/world/adapter/remote`;

export const MANAGED_FLAG_GATES: readonly ManagedFlagGate[] = [
  {
    flagSource: "the-storm-skylands-access",
    keyFile: `${REMOTE}/skylands/src/main/java/com/shepherdjerred/thestorm/skylands/adapter/remote/FlagsSkylandsAccess.java`,
    type: "variant",
  },
  {
    flagSource: "the-storm-skylands-launch",
    keyFile: `${REMOTE}/skytravel/src/main/java/com/shepherdjerred/thestorm/skytravel/adapter/paper/LaunchFlights.java`,
    expectedDefault: true,
  },
  {
    flagSource: "the-storm-stargates",
    keyFile: `${REMOTE}/mechanics/src/main/java/com/shepherdjerred/thestorm/mechanics/adapter/remote/FlagsStargatesGate.java`,
    expectedDefault: true,
  },
  {
    flagSource: "the-storm-sndbots-chat",
    keyFile: `${rwfbots}/FlagsChatGate.java`,
    expectedDefault: true,
  },
  {
    flagSource: "the-storm-sndbots-learning",
    keyFile: `${rwfbots}/FlagsLearningGate.java`,
  },
  {
    flagSource: "the-storm-sndbots-bonding",
    keyFile: `${rwfbots}/FlagsBondingGate.java`,
    expectedDefault: true,
  },
  {
    flagSource: "the-storm-merchant",
    keyFile: `${world}/FlagsMerchantGate.java`,
    expectedDefault: true,
  },
  {
    flagSource: "the-storm-snd",
    keyFile: `${rwf}/FlagsSndGate.java`,
    expectedDefault: true,
  },
  {
    flagSource: "the-storm-snd-kits",
    keyFile: `${rwf}/FlagsSndKitsGate.java`,
    expectedDefault: true,
  },
  {
    flagSource: "the-storm-snd-killstreaks",
    keyFile: `${rwf}/FlagsSndKillstreaksGate.java`,
    expectedDefault: true,
  },
  ...(
    [
      ["the-storm-snd-match-flow", "MATCH_FLOW_FLAG_KEY"],
      ["the-storm-snd-carry-over", "CARRY_OVER_FLAG_KEY"],
      ["the-storm-snd-death-feed", "DEATH_FEED_FLAG_KEY"],
      ["the-storm-snd-team-chat", "TEAM_CHAT_FLAG_KEY"],
      ["the-storm-snd-spectator-tools", "SPECTATOR_TOOLS_FLAG_KEY"],
      ["the-storm-snd-bomb-effects", "BOMB_EFFECTS_FLAG_KEY"],
      ["the-storm-snd-stats", "STATS_FLAG_KEY"],
      ["the-storm-snd-host-settings", "HOST_SETTINGS_FLAG_KEY"],
      ["the-storm-snd-candidate-visits", "CANDIDATE_VISITS_FLAG_KEY"],
      ["the-storm-snd-restart", "RESTART_FLAG_KEY"],
      ["the-storm-snd-bot-cheats", "BOT_CHEATS_FLAG_KEY"],
    ] as const
  ).map(([flagSource, keyConstant]) => ({
    flagSource,
    keyFile: `${rwf}/FlagsSndFeatures.java`,
    keyConstant,
    expectedDefault: true,
  })),
];

const InventorySchema = z.object({
  flags: z.array(
    z
      .object({
        source: z.string(),
        key: z.string(),
        namespace: z.string(),
        type: z.string(),
        default: z.unknown(),
      })
      .loose(),
  ),
});
type Inventory = z.infer<typeof InventorySchema>;

function javaConstant(file: string, text: string, name: string): string {
  const match = new RegExp(
    `private static final String ${name} = "([^"]+)";`,
    "u",
  ).exec(text);
  const value = match?.[1];
  if (value === undefined) {
    throw new Error(`missing Flags client constant ${name} in ${file}`);
  }
  return value;
}

/** Every mismatch between the Java flag gates and the inventory. */
export function managedFlagViolations(
  inventory: Inventory,
  readJava: (file: string) => string,
  gates: readonly ManagedFlagGate[] = MANAGED_FLAG_GATES,
): string[] {
  const violations: string[] = [];
  for (const gate of gates) {
    const matches = inventory.flags.filter(
      (flag) => flag.source === gate.flagSource,
    );
    const flag = matches[0];
    if (flag === undefined || matches.length !== 1) {
      violations.push(
        `expected exactly one managed flag for ${gate.flagSource}`,
      );
      continue;
    }
    const key = javaConstant(
      gate.keyFile,
      readJava(gate.keyFile),
      gate.keyConstant ?? "FLAG_KEY",
    );
    if (
      flag.type !== (gate.type ?? "boolean") ||
      (gate.type === undefined &&
        flag.default !== (gate.expectedDefault ?? false)) ||
      flag.key !== key ||
      flag.namespace !== STORM_CATALOG
    ) {
      violations.push(
        `Flags ${gate.flagSource} identifiers differ from managed inventory`,
      );
    }
  }
  return violations;
}

if (import.meta.main) {
  const packageRoot = path.resolve(import.meta.dir, "..");
  const inventory = InventorySchema.parse(
    await Bun.file(
      path.join(
        packageRoot,
        "../feature-flags/src/managed-flag-inventory.json",
      ),
    ).json(),
  );
  const sources = new Map<string, string>();
  for (const gate of MANAGED_FLAG_GATES) {
    if (!sources.has(gate.keyFile)) {
      sources.set(
        gate.keyFile,
        await Bun.file(path.join(packageRoot, gate.keyFile)).text(),
      );
    }
  }
  const violations = managedFlagViolations(inventory, (file) => {
    const text = sources.get(file);
    if (text === undefined) throw new Error(`unread Java source ${file}`);
    return text;
  });
  for (const violation of violations) console.error(violation);
  process.exitCode = violations.length === 0 ? 0 : 1;
}
