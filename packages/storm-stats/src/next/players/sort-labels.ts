import type { PlayerSortField } from "@shepherdjerred/storm-stats/shared/contract.ts";

/** What each order is called, in the list's picker and above its column. */
export const SORTS: Readonly<
  Record<PlayerSortField, { readonly label: string; readonly header: string }>
> = {
  activePlaytime: { label: "Hours played", header: "Hours" },
  connectedPlaytime: {
    label: "Hours with time away",
    header: "Hours with time away",
  },
  sessions: { label: "Visits", header: "Visits" },
  lastSeen: { label: "Last seen", header: "Last seen" },
  firstSeen: { label: "First joined", header: "First joined" },
  activityIndex: { label: "How often they play", header: "How often" },
  powerLevel: { label: "Skill power", header: "Skill power" },
  crystals: { label: "Crystals", header: "Crystals" },
  advancements: { label: "All-time unlocks", header: "All-time unlocks" },
  blocksMined: {
    label: "All-time blocks mined",
    header: "All-time blocks mined",
  },
  questPoints: { label: "Quest points", header: "Quest points" },
  pvpKills: { label: "Players defeated", header: "Players defeated" },
  rwfWins: {
    label: "Search and Destroy wins",
    header: "Search and Destroy wins",
  },
  name: { label: "Name", header: "Player" },
};
