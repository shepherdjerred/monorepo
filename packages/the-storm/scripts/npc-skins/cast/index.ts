/** Every scripted NPC's skin, grouped as they are found around Spawn. */
import { MARKET } from "./market.ts";
import { MORE_NEIGHBOURS } from "./more-neighbours.ts";
import { NEIGHBOURS } from "./neighbours.ts";
import { SEASONAL } from "./seasonal.ts";
import { SERVICES } from "./services.ts";
import type { Look } from "./shared.ts";
import { WATCH } from "./watch.ts";
import { WORKERS } from "./workers.ts";

const GROUPS: readonly { title: string; looks: readonly Look[] }[] = [
  { title: "Trainers and services", looks: SERVICES },
  { title: "Market and town", looks: MARKET },
  { title: "Workers", looks: WORKERS },
  { title: "Neighbours", looks: [...NEIGHBOURS, ...MORE_NEIGHBOURS] },
  { title: "The Storm Watch", looks: WATCH },
  { title: "Seasonal", looks: SEASONAL },
];

export const CAST: readonly Look[] = GROUPS.flatMap((group) => group.looks);
