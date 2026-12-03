import {
  getItemInfo,
  getRuneInfo,
  getRuneTreeInfo,
  summoner,
} from "@scout-for-lol/data";
import {
  reportItemCatalog,
  type ItemTier,
} from "@scout-for-lol/data/model/reports/report-query-items.ts";
import type { SetupItem } from "@scout-for-lol/design-system/domain/rows/setup-row";
import type { DetailParticipant, StoryParticipant } from "./match-model.ts";

const TIER_BY_ITEM = new Map<number, ItemTier>(
  reportItemCatalog().map(({ rawId, item }) => [rawId, item.tier] as const),
);

/** What a player carries that is not part of the build. */
const CARRIED_TIERS = new Set<ItemTier>(["consumable", "trinket"]);

export function itemName(itemId: number): string {
  const item = getItemInfo(itemId);
  if (item === undefined) {
    throw new Error(`Unknown item id ${itemId.toString()}`);
  }
  return item.name;
}

function itemEntry(itemId: number): SetupItem {
  return {
    label: itemName(itemId),
    asset: { kind: "item", key: itemId },
  };
}

export type BuiltItems = {
  items: SetupItem[];
  /** The items are in the order they were bought. */
  sequence: boolean;
};

/** The items held at the end of the game, minus what is only carried. */
function finalBuild(viewer: DetailParticipant): number[] {
  return viewer.loadout.itemIds.filter((id) => {
    if (id <= 0) return false;
    const tier = TIER_BY_ITEM.get(id);
    return tier === undefined || !CARRIED_TIERS.has(tier);
  });
}

/**
 * The final items in the order they were bought. Each held item takes the
 * earliest unsold purchase of it. A purchase with no matching held item was
 * sold or consumed into something else (a boot upgrade, a finished component),
 * so it is dropped; a held item with no purchase was granted by the game (a
 * quest upgrade) and follows the purchased ones, in slot order.
 */
function inPurchaseOrder(
  held: readonly number[],
  steps: readonly { itemId: number; soldAtMs: number | null }[],
): { ordered: number[]; granted: number[] } {
  const remaining = new Map<number, number>();
  for (const id of held) remaining.set(id, (remaining.get(id) ?? 0) + 1);
  const ordered: number[] = [];
  for (const step of steps) {
    const count = remaining.get(step.itemId) ?? 0;
    if (count === 0 || step.soldAtMs !== null) continue;
    remaining.set(step.itemId, count - 1);
    ordered.push(step.itemId);
  }
  const granted: number[] = [];
  for (const id of held) {
    const count = remaining.get(id) ?? 0;
    if (count === 0) continue;
    remaining.set(id, count - 1);
    granted.push(id);
  }
  return { ordered, granted };
}

/**
 * The viewer's items: what they held at the end of the game. With a timeline
 * they are in purchase order, then whatever the game granted. Without one they
 * are the final slots, which state no order.
 */
export function builtItems(
  viewer: DetailParticipant,
  story: StoryParticipant | undefined,
): BuiltItems {
  const held = finalBuild(viewer);
  const steps = story?.buildOrder ?? null;
  if (steps === null) {
    return { items: held.map((id) => itemEntry(id)), sequence: false };
  }
  const { ordered, granted } = inPurchaseOrder(held, steps);
  return {
    items: [...ordered, ...granted].map((id) => itemEntry(id)),
    sequence: ordered.length > 0,
  };
}

/** The keystone and the second tree; none for a record with no rune page. */
export function builtRunes(viewer: DetailParticipant): SetupItem[] {
  const { runes } = viewer.loadout;
  if (runes === null) return [];
  const keystoneId = runes.primaryRuneIds[0];
  const keystone = getRuneInfo(keystoneId);
  if (keystone === undefined) {
    throw new Error(`Unknown rune id ${keystoneId.toString()}`);
  }
  const second = getRuneTreeInfo(runes.secondaryStyleId);
  if (second === undefined) {
    throw new Error(
      `Unknown rune tree id ${runes.secondaryStyleId.toString()}`,
    );
  }
  return [
    {
      label: keystone.name,
      asset: { kind: "rune", key: keystone.icon },
      keystone: true,
    },
    {
      label: `${second.name} second`,
      asset: { kind: "rune", key: second.icon },
    },
  ];
}

export function builtSpells(viewer: DetailParticipant): SetupItem[] {
  return viewer.loadout.summonerSpellIds.map((spellId) => {
    const spell = Object.values(summoner.data).find(
      (candidate) => Number(candidate.key) === spellId,
    );
    if (spell === undefined) {
      throw new Error(`Unknown summoner spell id ${spellId.toString()}`);
    }
    return { label: spell.name, asset: { kind: "spell", key: spell.id } };
  });
}
