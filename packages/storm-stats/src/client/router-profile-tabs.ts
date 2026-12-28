const PLAYER_TAB_IDS = [
  "history",
  "connection",
  "compare",
  "friends",
  "overview",
  "progression",
  "survival",
  "combat",
  "economy",
  "minigames",
  "staff",
] as const;

export const PLAYER_TABS = new Set<string>(PLAYER_TAB_IDS);
export type ProfileTabId = (typeof PLAYER_TAB_IDS)[number];

export function resolveProfileTab(
  rawTab: string,
  isStaff: boolean,
): ProfileTabId {
  const parsed = PLAYER_TAB_IDS.find((id) => id === rawTab) ?? "overview";
  return !isStaff && parsed === "staff" ? "overview" : parsed;
}
