/**
 * The one side list of the Economy pages: Economy itself and Item prices, which
 * is one of them.
 */
import {
  sectionGroup,
  type SideGroup,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { ItemIcon } from "@shepherdjerred/storm-stats/next/items/item-icon.tsx";
import { economySections } from "./sections.ts";

/** The pictures of the first group's links, in its order. */
const PICTURES = [
  "amethyst_shard",
  "comparator",
  "gold_ingot",
  "emerald",
  "name_tag",
];

const EARNING = [
  {
    label: "Crystals",
    href: "https://docs.ts-mc.net/trading/crystals/",
  },
  {
    label: "Daily and weekly quests",
    href: "https://docs.ts-mc.net/adventures/daily-and-weekly-quests/",
  },
  {
    label: "Skill milestones",
    href: "https://docs.ts-mc.net/progression/skills/",
  },
  {
    label: "Your own chest shop",
    href: "https://docs.ts-mc.net/trading/shops/",
  },
  {
    label: "Seasonal events",
    href: "https://docs.ts-mc.net/adventures/seasonal-events/",
  },
];

export function economyGroups({
  itemsHref = "/items",
  underItems = false,
}: {
  /** Item prices with the reader's filters. */
  readonly itemsHref?: string;
  /** On a page below that list, such as one item's. */
  readonly underItems?: boolean;
} = {}): SideGroup[] {
  const links = [
    ...sectionGroup("/economy", economySections).links,
    { href: itemsHref, label: "Item prices", current: underItems },
  ].map((link, index) => {
    const id = PICTURES[index];
    return id === undefined
      ? link
      : { ...link, icon: <ItemIcon id={id} size={16} /> };
  });
  return [{ links }, { label: "Earning crystals", links: EARNING }];
}
