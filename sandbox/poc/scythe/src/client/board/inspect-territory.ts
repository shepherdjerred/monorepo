import type { InspectionEntry } from "#client/app/inspection.tsx";
import { FACTIONS } from "#engine/data/factions.ts";
import { getHexDef } from "#engine/data/board.ts";
import { ruleLinks } from "#client/modals/rule-links.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import { getHexController } from "#engine/rules/control.ts";
import { quoteProduction, TERRAIN_OUTPUT } from "#engine/rules/production.ts";
const UNIT = {
  character: "May carry resources, visit encounters, and claim a Factory card.",
  mech: "May carry friendly workers and resources. Load or drop cargo before each leg of a move.",
  worker: "Produces on this territory and may carry resources when moving.",
};
const RESOURCE = {
  wood: "Spend this resource to Build a structure on a worker territory.",
  metal: "Spend this resource to Deploy a mech on a worker territory.",
  oil: "Spend this resource to Upgrade a top-row benefit and reduce a bottom-row cost.",
  food: "Spend this resource to Enlist a recruit and unlock an ongoing bonus.",
};
const STRUCTURE = {
  mine: "Its owner can move units between this Mine and a printed tunnel in one step, even when another faction controls this territory.",
  mill: "On Produce, the Mill works like an extra worker on its own territory.",
  armory: "Adds power to its owner's Trade action.",
  monument: "Adds popularity to its owner's Bolster action.",
};
const title = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function terrainRules(
  state: ViewerGameState,
  hex: ReturnType<typeof getHexDef>,
  controller: number | null,
  owner?: string,
) {
  if (hex.terrain === "home")
    return owner === undefined
      ? "No faction started here. Crimea’s Wayfare lets its mechs and character move to this home base."
      : `${owner}'s home base.`;
  if (hex.terrain === "factory")
    return "End your character’s move here to claim your first Factory card. Control the Factory to score three territories.";
  if (hex.terrain === "lake")
    return "Entering a lake requires a faction ability. A controlled lake counts as one territory at the end of the game.";
  const output = TERRAIN_OUTPUT[hex.terrain];
  if (!output) throw new Error("Missing production type for " + hex.terrain);
  const amount =
    controller === null
      ? 0
      : quoteProduction(state, controller, [hex.id])
          .output.filter((site) => site.hexId === hex.id)
          .reduce((sum, site) => sum + site.amount, 0);
  if (amount > 0)
    return (
      "Produce yields " +
      String(amount) +
      " " +
      output +
      (output === "worker" && amount > 1 ? "s" : "") +
      " here."
    );
  if (
    controller !== null &&
    output === "worker" &&
    Object.values(state.units).filter(
      (u) =>
        u.ownerSeat === controller &&
        u.kind === "worker" &&
        u.location !== null,
    ).length === 8
  )
    return "All eight workers are deployed. Produce cannot add another worker here.";
  if (output === "worker")
    return "Each worker can produce one new worker from the supply.";
  return "Each worker here can produce 1 " + output + ".";
}
function territoryAssets(
  state: ViewerGameState,
  asset: (key: string) => string | null,
) {
  const image = (key: string) => {
    const url = asset(key);
    return url === null ? {} : { imageUrl: url };
  };
  const faction = (seat: number): InspectionEntry => {
    const p = state.players[seat];
    if (!p) throw new Error("Owner missing from projected board");
    const def = FACTIONS[p.faction];
    return {
      title: def.name,
      detail:
        p.displayName +
        " plays this faction with " +
        def.factionAbilityName +
        ".",
      ...image(`factions/${p.faction}`),
      links: [
        {
          title: def.factionAbilityName,
          detail: def.factionAbilityDescription,
        },
      ],
    };
  };

  return { image, faction };
}
function unitLinks(
  state: ViewerGameState,
  hexId: string,
  { image, faction }: ReturnType<typeof territoryAssets>,
) {
  const links: InspectionEntry[] = [];
  const units = Object.values(state.units).filter((u) => u.location === hexId);
  for (const p of state.players)
    for (const kind of ["character", "mech", "worker"] as const) {
      const n = units.filter(
        (u) => u.ownerSeat === p.seatIndex && u.kind === kind,
      ).length;
      if (n)
        links.push({
          title: `${FACTIONS[p.faction].name} · ${title(kind)}${n > 1 ? ` ×${String(n)}` : ""}`,
          detail: FACTIONS[p.faction].name + ". " + UNIT[kind],
          ...image(`icons/${kind}`),
          links: [faction(p.seatIndex), ...ruleLinks(UNIT[kind])],
        });
    }
  return links;
}

function territoryItems(
  state: ViewerGameState,
  hexId: string,
  { image, faction }: ReturnType<typeof territoryAssets>,
): InspectionEntry[] {
  const items = unitLinks(state, hexId, { image, faction });
  const resources = Object.values(state.resources).filter(
    (r) => r.hexId === hexId,
  );
  for (const kind of ["food", "wood", "metal", "oil"] as const) {
    const n = resources.filter((r) => r.type === kind).length;
    if (n)
      items.push({
        title: `${title(kind)} ×${String(n)}`,
        detail: RESOURCE[kind],
        ...image(`icons/${kind}`),
        links: ruleLinks(RESOURCE[kind]),
      });
  }
  for (const s of Object.values(state.structures))
    if (s.location === hexId)
      items.push({
        title: title(s.kind),
        detail: faction(s.ownerSeat).title + ". " + STRUCTURE[s.kind],
        ...image(`icons/${s.kind}`),
        links: [faction(s.ownerSeat), ...ruleLinks(STRUCTURE[s.kind])],
      });
  if (state.encounterTokens.includes(hexId))
    items.push({
      title: "Encounter token",
      detail: "A character ending movement here draws an encounter.",
      ...image("icons/encounter"),
    });
  return items;
}

export function inspectTerritory(
  state: ViewerGameState,
  hexId: string,
  asset: (key: string) => string | null,
): InspectionEntry {
  const hex = getHexDef(hexId);
  const assets = territoryAssets(state, asset);
  const { image, faction } = assets;
  const items = territoryItems(state, hexId, assets);
  const owner = state.players.find((p) => p.faction === hex.homeFaction);
  const controller = getHexController(state, hexId);
  const controllingPlayer =
    controller === null ? undefined : state.players[controller];
  const terrain = terrainRules(
    state,
    hex,
    controller,
    owner ? FACTIONS[owner.faction].name : undefined,
  );
  const rule = [
    controllingPlayer && hex.terrain !== "home"
      ? controller === state.viewerSeat
        ? "You control this territory."
        : FACTIONS[controllingPlayer.faction].name + " controls this territory."
      : "",
    terrain,
    hex.isTunnel ? "Tunnel entrance." : "",
  ]
    .filter(Boolean)
    .join("\n");

  const links = ruleLinks(rule);
  if (owner && hex.terrain === "home") links.unshift(faction(owner.seatIndex));
  return {
    title: hex.terrain === "home" ? "Home base" : title(hex.terrain),
    detail: rule,
    links,
    ...(items.length > 0 ? { items } : {}),
    ...(hex.terrain === "home" ? {} : image(`terrain/${hex.terrain}`)),
  };
}
