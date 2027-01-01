// Usage text for `toolkit mc`; `--help` on a subcommand prints its lines.
import { FILES_USAGE } from "./mc-files.ts";
import { LIVE_USAGE } from "./mc-live.ts";
import { EVIDENCE_USAGE } from "./mc-evidence.ts";

export function failMcArgs(message: string): never {
  console.error(`Error: ${message}`);
  console.error(MC_USAGE);
  process.exit(1);
}

export function intOption(
  raw: unknown,
  name: string,
  fallback: number,
): number {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== "string" || !/^\d+$/u.test(raw)) {
    failMcArgs(`${name} must be a non-negative integer`);
  }
  return Number(raw);
}

export const MC_USAGE = `
toolkit mc — drive Minecraft sandboxes through the mc-harness daemon

Daemon (runs from the monorepo checkout, or live-only from TOOLKIT_MC_RUNTIME_ROOT; local
sandboxes need Docker; other commands start it):
  toolkit mc daemon start [--ttl 4h]
  toolkit mc daemon status [--json]
  toolkit mc daemon stop                 Also removes sandboxes not started with --keep

Sandboxes (Paper 26.3 + WorldEdit + MCBridge; build MCBridge first). Profiles:
paper, storm-dev (Docker by default); storm-prod, storm-candidate (the published
image; cluster by default, ttl ≤ 8h):
  toolkit mc sandbox up [--profile paper] [--provider docker|kubernetes] [--world flat|void|real-map] [--world-dir /absolute/saved/world] [--map-directory saved-map --map-spawn '[x,y,z]'] [--capture-feature stargates|quests|shards|arena|rwf|advancements] [--rollout-url <https-url> --rollout-deployment <catalog>/<stage>] [--ttl 2h] [--keep] [--artifact-file original-artifact.json] [--json]
  toolkit mc sandbox ls [--json]
  toolkit mc sandbox down <id…> | --all

Target commands (--target <sandbox-id> | live; defaults to the only running sandbox,
never to live):
  toolkit mc info                        Versions, worlds, plugins, capabilities
  toolkit mc cmd <command…>              Console command with captured output
  toolkit mc cmd --console-log <command…>  Send to a disposable sandbox console; replies appear in mc logs
  toolkit mc we --world <w> [--pos1 x,y,z] [--pos2 x,y,z] [--at x,y,z] [--affects x1,y1,z1:x2,y2,z2] "<//command>"
  toolkit mc we-undo [--steps 1]
  toolkit mc paste --world <w> --file f.schem --at x,y,z [--rotate 0|90|180|270] [--ignore-air]
  toolkit mc region read --world <w> <x1,y1,z1> <x2,y2,z2> [--out f.json]
  toolkit mc snapshot create --world <w> <x1,y1,z1> <x2,y2,z2> [--label s]
  toolkit mc snapshot ls | get <id> --out f.schem | restore <id>
  toolkit mc players
  toolkit mc registry --out f.json       Block registry (feeds mc-harness gen-registry)
  toolkit mc events [--since 0] [--limit 200]
  toolkit mc logs [-n 200]

Actors (Citizens player NPCs; profiles paper and storm-dev):
  toolkit mc actor spawn <name> --world <w> --at x,y,z [--game-mode SURVIVAL] [--op] [--pickup-items]
  toolkit mc actor ls | observe <name> | quit <name…> | --all
  toolkit mc actor act <name> goto|look|break|use --pos x,y,z [--range 1] [--timeout 30000]
  toolkit mc actor act <name> place --pos x,y,z --block <state>
  toolkit mc actor act <name> equip --item <id> [--count 1] [--slot hand]
  toolkit mc actor act <name> command|chat <text…>
  toolkit mc actor act <name> attack --entity <uuid> | --type <entity-type>

Real client (a rendered Minecraft client the daemon runs against a sandbox; offline
mode in sandboxes, authenticated Prism on live; needs a desktop session and Java 25):
  toolkit mc client start [--target <id>] [--name HarnessClient] [--op] [--game-mode creative] [--ready-timeout <seconds>] [--json]
  toolkit mc client start --target live --reason "<why>"   Dedicated restricted Prism control
  toolkit mc client start --target live --account XiguaJerred --reason <why> [--json]
  toolkit mc client ls | status [--name n] [--json]
  toolkit mc client look <yaw> <pitch>   Yaw 0 south, 90 west, 180 north, 270 east; pitch 90 is down
  toolkit mc client move <forward|back|left|right|jump|sneak|sprint|attack|use…> [--ticks 20]
  toolkit mc client hotbar <0-8> | use | attack | release
  toolkit mc client command <text…>     Runs as the player (no leading slash)
  toolkit mc client capture [--out f.png]   Screenshot of the rendered frame
  toolkit mc client screen-inspect|messages|pan [--args <json>] [--name n] [--json]
  toolkit mc client stop [--name n] | --all
Live move, hotbar and stop require --reason. Use, attacks and commands are
disabled in live clients.
--name picks the client when several run (default: the only one).

Documentation capture (authenticated live media; private rehearsal and recovery):
  toolkit mc capture doctor --target live [--account XiguaJerred]
  toolkit mc capture site find|select --target <id|live> --reason <why>
  toolkit mc capture run <scene.ts> --site <site.json> --target live --reason <why>
  toolkit mc capture observe <presentation.json> --target <id|live> --account XiguaJerred --reason <why> [--seconds 3]
  toolkit mc capture rehearse <scene.ts> --site <site.json> --target <sandbox-id> --reason <why>
  toolkit mc capture status|stop|render|review <run-id>
  toolkit mc capture recover <run-id> --target live --reason <why>
  toolkit mc capture export <run-id> --docs ts-mc-docs

${LIVE_USAGE}

${FILES_USAGE}

${EVIDENCE_USAGE}

Playtests (scenario files; sandbox-only):
  toolkit mc playtest run <file|dir…> [--target <id> | --profile paper|storm-dev] [--grep s] [--keep]
  toolkit mc playtest ls | show <run-id>
  toolkit mc playtest new <name> [--dir playtests]

Common options: --target <id|live>, --session <name> (WorldEdit session, default "agent"), --json, --reason <why>, --allow-players, --allow-protected, --confirm-dangerous
--record <buildDir> on cmd, we and paste appends the op to that build's op log on success.
Use "cmd -- <command>" for negative coordinates, and --pos1=x,y,z when a value starts with "-".

Build workflow (capture → canvas → author → run/render/lint → replay → promote → undo):
  toolkit mc build help
`;

/** The usage lines for one subcommand, e.g. `toolkit mc we --help`. */
export function subcommandUsage(subcommand: string): string {
  const lines = MC_USAGE.split("\n").filter((line) =>
    line.trimStart().startsWith(`toolkit mc ${subcommand}`),
  );
  if (lines.length === 0) {
    return MC_USAGE;
  }
  const common = MC_USAGE.split("\n").find((line) =>
    line.startsWith("Common options:"),
  );
  return [...lines, "", common ?? ""].join("\n");
}
