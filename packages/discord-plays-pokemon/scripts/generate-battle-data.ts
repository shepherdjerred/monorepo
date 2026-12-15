// Generates the committed move and item catalogs from the exact
// pokeemerald-wasm source pin used to build the emulator.
//
//   bun scripts/generate-battle-data.ts

import { formatGeneratedFiles } from "./format-generated.ts";
import { readOttohgSha } from "./lib/pokeemerald-pin.ts";

type Catalog = {
  names: string[];
  idsByNormalizedName: Record<string, number>;
};

export type ItemBattleUse =
  | "unavailable"
  | "direct"
  | "escape"
  | "party"
  | "move"
  | "poke-ball";

type RenderCatalogOptions = {
  sourceRef: string;
  generatorPath: string;
  countExport: string;
  namesExport: string;
  lookupName: string;
  displayNameFunction: string;
  resolverFunction: string;
  entityLabel: string;
  names: string[];
  idsByNormalizedName: Record<string, number>;
};

const MOVE_TARGET_VALUES: Readonly<Record<string, number>> = {
  MOVE_TARGET_SELECTED: 0,
  MOVE_TARGET_DEPENDS: 1,
  MOVE_TARGET_USER_OR_SELECTED: 1 << 1,
  MOVE_TARGET_RANDOM: 1 << 2,
  MOVE_TARGET_BOTH: 1 << 3,
  MOVE_TARGET_USER: 1 << 4,
  MOVE_TARGET_FOES_AND_ALLY: 1 << 5,
  MOVE_TARGET_OPPONENTS_FIELD: 1 << 6,
};

function addUniqueName(
  names: Map<string, string>,
  symbol: string,
  displayName: string,
): void {
  const previous = names.get(symbol);
  if (previous !== undefined) {
    throw new Error(
      `duplicate name for ${symbol}: ${JSON.stringify(previous)} and ${JSON.stringify(displayName)}`,
    );
  }
  names.set(symbol, displayName);
}

function extractNumericDefines(
  source: string,
  prefix: string,
  countSymbol: string,
): { definitions: { symbol: string; id: number }[]; count: number } {
  const definitions: { symbol: string; id: number }[] = [];
  const definePattern = /^#define\s+([A-Z0-9_]+)\s+(\d+)\s*$/gm;
  for (const match of source.matchAll(definePattern)) {
    const symbol = match[1];
    const idText = match[2];
    if (symbol === undefined || idText === undefined) {
      throw new Error("invalid numeric definition");
    }
    if (symbol === countSymbol) {
      return { definitions, count: Number(idText) };
    }
    if (symbol.startsWith(prefix)) {
      definitions.push({ symbol, id: Number(idText) });
    }
  }
  throw new Error(`${countSymbol} not found`);
}

function validateContiguousRange(
  symbolsById: ReadonlyMap<number, string>,
  count: number,
  prefix: string,
): void {
  for (let id = 0; id < count; id += 1) {
    if (!symbolsById.has(id)) {
      throw new Error(`${prefix} catalog is missing ID ${String(id)}`);
    }
  }
}

export function parseContiguousIds(
  source: string,
  prefix: string,
  countSymbol: string,
): Map<string, number> {
  const { definitions, count } = extractNumericDefines(
    source,
    prefix,
    countSymbol,
  );
  const ids = new Map<string, number>();
  const symbolsById = new Map<number, string>();
  for (const { symbol, id } of definitions) {
    if (ids.has(symbol)) {
      throw new Error(`duplicate ID definition for ${symbol}`);
    }
    if (id < 0 || id >= count) {
      throw new Error(
        `${symbol} has ID ${String(id)} outside 0..${String(count - 1)}`,
      );
    }
    const previousSymbol = symbolsById.get(id);
    if (previousSymbol !== undefined) {
      throw new Error(
        `ID ${String(id)} is assigned to both ${previousSymbol} and ${symbol}`,
      );
    }
    ids.set(symbol, id);
    symbolsById.set(id, symbol);
  }
  validateContiguousRange(symbolsById, count, prefix);
  if (ids.size !== count) {
    throw new Error(
      `${prefix} catalog has ${String(ids.size)} definitions, expected ${String(count)}`,
    );
  }
  return ids;
}

export function parseMoveNames(source: string): Map<string, string> {
  const names = new Map<string, string>();
  const pattern = /\[(MOVE_\w+)\]\s*=\s*_\("([^"]*)"\)/g;
  for (const match of source.matchAll(pattern)) {
    const symbol = match[1];
    const displayName = match[2];
    if (symbol === undefined || displayName === undefined) {
      throw new Error("invalid move name definition");
    }
    addUniqueName(names, symbol, displayName);
  }
  return names;
}

function resolveItemSymbol(
  designatedSymbol: string,
  body: string,
  ids: ReadonlyMap<string, number>,
): string {
  const itemIdSymbol = /\.itemId\s*=\s*(ITEM_\w+)/.exec(body)?.[1];
  const symbol = ids.has(designatedSymbol) ? designatedSymbol : itemIdSymbol;
  if (symbol === undefined || !ids.has(symbol)) {
    throw new Error(
      `item definition ${designatedSymbol} does not resolve to a numeric item ID`,
    );
  }
  return symbol;
}

export function parseItemNames(
  source: string,
  ids: Map<string, number>,
): Map<string, string> {
  const names = new Map<string, string>();
  const entries = [...source.matchAll(/^\s*\[ITEM_\w+\]\s*=\s*$/gm)];
  for (const [index, match] of entries.entries()) {
    const trimmedDesignator = match[0].trim();
    const closingBracket = trimmedDesignator.indexOf("]");
    if (closingBracket === -1) {
      throw new Error(`invalid item designator ${trimmedDesignator}`);
    }
    const designatedSymbol = trimmedDesignator.slice(1, closingBracket);
    const nextEntry = entries[index + 1];
    const body = source.slice(match.index, nextEntry?.index);
    const displayName = /\.name\s*=\s*_\("([^"]*)"\)/.exec(body)?.[1];
    if (displayName === undefined) {
      throw new Error(`item name missing for ${designatedSymbol}`);
    }
    const symbol = resolveItemSymbol(designatedSymbol, body, ids);
    addUniqueName(names, symbol, displayName);
  }
  return names;
}

function buildIndexedValues<T>(
  ids: ReadonlyMap<string, number>,
  values: ReadonlyMap<string, T>,
  label: string,
): T[] {
  const indexed: (T | undefined)[] = Array.from({ length: ids.size });
  for (const [symbol, id] of ids) {
    const value = values.get(symbol);
    if (value === undefined) {
      throw new Error(`${label} missing for ${symbol}`);
    }
    indexed[id] = value;
  }
  return indexed.map((value, id) => {
    if (value === undefined) {
      throw new Error(`${label} missing for ID ${String(id)}`);
    }
    return value;
  });
}

export function parseMoveTargets(
  source: string,
  ids: ReadonlyMap<string, number>,
): number[] {
  const targets = new Map<string, number>();
  const entries = [...source.matchAll(/^\s*\[MOVE_\w+\]\s*=\s*$/gm)];
  for (const [index, match] of entries.entries()) {
    const designator = match[0].trim();
    const closingBracket = designator.indexOf("]");
    if (closingBracket === -1) {
      throw new Error("move target designator is missing a closing bracket");
    }
    const symbol = designator.slice(1, closingBracket);
    if (!ids.has(symbol)) {
      throw new Error(`move target does not resolve to a numeric move ID`);
    }
    const nextEntry = entries[index + 1];
    const body = source.slice(match.index, nextEntry?.index);
    const targetSymbol = /\.target\s*=\s*(MOVE_TARGET_\w+)/.exec(body)?.[1];
    if (targetSymbol === undefined) {
      throw new Error(`move target missing for ${symbol}`);
    }
    const target = MOVE_TARGET_VALUES[targetSymbol];
    if (target === undefined) {
      throw new Error(`unknown move target ${targetSymbol} for ${symbol}`);
    }
    if (targets.has(symbol)) {
      throw new Error(`duplicate move target for ${symbol}`);
    }
    targets.set(symbol, target);
  }
  return buildIndexedValues(ids, targets, "move target");
}

function battleUseFromItemBody(body: string): ItemBattleUse {
  const battleUseFunction = /\.battleUseFunc\s*=\s*(\w+)/.exec(body)?.[1];
  switch (battleUseFunction) {
    case undefined:
      return "unavailable";
    case "ItemUseInBattle_EnigmaBerry":
      return "party";
    case "ItemUseInBattle_StatIncrease":
      return "direct";
    case "ItemUseInBattle_Escape":
      return "escape";
    case "ItemUseInBattle_Medicine":
      return "party";
    case "ItemUseInBattle_PPRecovery":
      return "move";
    case "ItemUseInBattle_PokeBall":
      return "poke-ball";
    default:
      throw new Error(`unknown battle item function ${battleUseFunction}`);
  }
}

export function parseItemBattleUses(
  source: string,
  ids: ReadonlyMap<string, number>,
): ItemBattleUse[] {
  const uses = new Map<string, ItemBattleUse>();
  const entries = [...source.matchAll(/^\s*\[ITEM_\w+\]\s*=\s*$/gm)];
  for (const [index, match] of entries.entries()) {
    const trimmedDesignator = match[0].trim();
    const closingBracket = trimmedDesignator.indexOf("]");
    if (closingBracket === -1) {
      throw new Error(`invalid item designator ${trimmedDesignator}`);
    }
    const designatedSymbol = trimmedDesignator.slice(1, closingBracket);
    const nextEntry = entries[index + 1];
    const body = source.slice(match.index, nextEntry?.index);
    const symbol = resolveItemSymbol(designatedSymbol, body, ids);
    if (uses.has(symbol)) {
      throw new Error(`duplicate battle item use for ${symbol}`);
    }
    uses.set(symbol, battleUseFromItemBody(body));
  }
  return buildIndexedValues(ids, uses, "battle item use");
}

export function normalizeCatalogName(value: string): string {
  return value
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim()
    .replaceAll(/\s+/g, " ");
}

export function buildCatalog(
  ids: Map<string, number>,
  displayNames: Map<string, string>,
): Catalog {
  if (ids.size !== displayNames.size) {
    throw new Error(
      `catalog has ${String(ids.size)} IDs but ${String(displayNames.size)} names`,
    );
  }

  const namesById = new Map<number, string>();
  const idsByNormalizedName: Record<string, number> = {};
  for (const [symbol, id] of ids) {
    const displayName = displayNames.get(symbol);
    if (displayName === undefined) {
      throw new Error(`catalog name missing for ${symbol}`);
    }
    namesById.set(id, displayName);

    // "-" and "????????" are upstream placeholders, not user-addressable
    // catalog names.
    const normalizedName = normalizeCatalogName(displayName);
    if (normalizedName.length === 0) continue;
    const previousId = idsByNormalizedName[normalizedName];
    if (previousId !== undefined && previousId !== id) {
      throw new Error(
        `normalized name ${JSON.stringify(normalizedName)} maps to IDs ${String(previousId)} and ${String(id)}`,
      );
    }
    idsByNormalizedName[normalizedName] = id;
  }

  for (const symbol of displayNames.keys()) {
    if (!ids.has(symbol)) {
      throw new Error(`catalog ID missing for ${symbol}`);
    }
  }
  const names = Array.from({ length: ids.size }, (_, id) => {
    const name = namesById.get(id);
    if (name === undefined) {
      throw new Error(`catalog contains no name for ID ${String(id)}`);
    }
    return name;
  });
  return { names, idsByNormalizedName };
}

export function renderCatalogModule(options: RenderCatalogOptions): string {
  return `// AUTO-GENERATED by ${options.generatorPath} — do not edit by hand.
// Source: ottohg/pokeemerald-wasm@${options.sourceRef}

export const ${options.countExport} = ${String(options.names.length)};

export const ${options.namesExport}: readonly string[] = ${JSON.stringify(options.names)};

const ${options.lookupName}: Readonly<Record<string, number>> = ${JSON.stringify(options.idsByNormalizedName)};

function normalizeCatalogName(value: string): string {
  return value
    .normalize("NFKD")
    .replaceAll(/\\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim()
    .replaceAll(/\\s+/g, " ");
}

export function ${options.displayNameFunction}(id: number): string {
  const name = ${options.namesExport}[id];
  if (name === undefined) {
    throw new RangeError(\`unknown ${options.entityLabel} ID: \${String(id)}\`);
  }
  return name;
}

export function ${options.resolverFunction}(name: string): number | undefined {
  return ${options.lookupName}[normalizeCatalogName(name)];
}
`;
}

export function renderMoveTargets(targets: readonly number[]): string {
  return `
export const MOVE_TARGETS: readonly number[] = ${JSON.stringify(targets)};

export function moveTarget(id: number): number {
  const target = MOVE_TARGETS[id];
  if (target === undefined) {
    throw new RangeError(\`unknown move ID: \${String(id)}\`);
  }
  return target;
}
`;
}

export function renderItemBattleUses(uses: readonly ItemBattleUse[]): string {
  const actionableUses: Record<number, ItemBattleUse> = {};
  for (const [id, use] of uses.entries()) {
    if (use !== "unavailable") actionableUses[id] = use;
  }
  return `
export type ItemBattleUse =
  | "unavailable"
  | "direct"
  | "escape"
  | "party"
  | "move"
  | "poke-ball";

export const ITEM_BATTLE_USES: Readonly<
  Partial<Record<number, ItemBattleUse>>
> = ${JSON.stringify(actionableUses)};

export function itemBattleUse(id: number): ItemBattleUse {
  if (!Number.isInteger(id) || id < 0 || id >= ITEMS_COUNT) {
    throw new RangeError(\`unknown item ID: \${String(id)}\`);
  }
  return ITEM_BATTLE_USES[id] ?? "unavailable";
}
`;
}

async function fetchText(rawRoot: string, path: string): Promise<string> {
  const response = await fetch(`${rawRoot}/${path}`);
  if (!response.ok) {
    throw new Error(`failed to fetch ${path}: ${String(response.status)}`);
  }
  return response.text();
}

export async function generateBattleData(): Promise<void> {
  const sourceRef = await readOttohgSha();
  const rawRoot = `https://raw.githubusercontent.com/ottohg/pokeemerald-wasm/${sourceRef}`;
  const [
    moveIdsSource,
    moveNamesSource,
    moveDataSource,
    itemIdsSource,
    itemNamesSource,
  ] = await Promise.all([
    fetchText(rawRoot, "include/constants/moves.h"),
    fetchText(rawRoot, "src/data/text/move_names.h"),
    fetchText(rawRoot, "src/data/battle_moves.h"),
    fetchText(rawRoot, "include/constants/items.h"),
    fetchText(rawRoot, "src/data/items.h"),
  ]);

  const moveIds = parseContiguousIds(moveIdsSource, "MOVE_", "MOVES_COUNT");
  const moves = buildCatalog(moveIds, parseMoveNames(moveNamesSource));
  const moveTargets = parseMoveTargets(moveDataSource, moveIds);
  const itemIds = parseContiguousIds(itemIdsSource, "ITEM_", "ITEMS_COUNT");
  const items = buildCatalog(itemIds, parseItemNames(itemNamesSource, itemIds));
  const itemBattleUses = parseItemBattleUses(itemNamesSource, itemIds);

  const moveOutput = new URL(
    "../packages/backend/src/game/battle/generated/move-names.ts",
    import.meta.url,
  ).pathname;
  const itemOutput = new URL(
    "../packages/backend/src/game/battle/generated/item-names.ts",
    import.meta.url,
  ).pathname;

  await Promise.all([
    Bun.write(
      moveOutput,
      `${renderCatalogModule({
        sourceRef,
        generatorPath: "scripts/generate-battle-data.ts",
        countExport: "MOVES_COUNT",
        namesExport: "MOVE_NAMES",
        lookupName: "MOVE_IDS_BY_NORMALIZED_NAME",
        displayNameFunction: "moveName",
        resolverFunction: "resolveMoveId",
        entityLabel: "move",
        names: moves.names,
        idsByNormalizedName: moves.idsByNormalizedName,
      })}${renderMoveTargets(moveTargets)}`,
    ),
    Bun.write(
      itemOutput,
      `${renderCatalogModule({
        sourceRef,
        generatorPath: "scripts/generate-battle-data.ts",
        countExport: "ITEMS_COUNT",
        namesExport: "ITEM_NAMES",
        lookupName: "ITEM_IDS_BY_NORMALIZED_NAME",
        displayNameFunction: "itemName",
        resolverFunction: "resolveItemId",
        entityLabel: "item",
        names: items.names,
        idsByNormalizedName: items.idsByNormalizedName,
      })}${renderItemBattleUses(itemBattleUses)}`,
    ),
  ]);
  await formatGeneratedFiles([moveOutput, itemOutput]);
  console.log(
    `wrote ${moveOutput} (${String(moves.names.length)} moves) and ${itemOutput} (${String(items.names.length)} items)`,
  );
}

if (import.meta.main) {
  await generateBattleData();
}
