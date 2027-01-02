/**
 * `/leaderboards#kills`, and `/leaderboards?skill=swords#skills`. Without a
 * fragment the page shows the playtime board.
 */
import { useLocation } from "@tanstack/react-router";
import {
  BoardIdSchema,
  SkillSchema,
  type BoardId,
} from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import type { StormSkill } from "@shepherdjerred/storm-stats/shared/contract.ts";

const PATH = "/leaderboards";

export function boardHref(board: BoardId, skill: StormSkill): string {
  return board === "skills"
    ? `${PATH}?skill=${skill}#skills`
    : `${PATH}#${board}`;
}

/** An address naming no board or skill that exists shows the first one. */
export function useBoardAddress() {
  const location = useLocation();
  const board = BoardIdSchema.safeParse(location.hash).data ?? "playtime";
  const named = new URLSearchParams(location.searchStr).get("skill");
  const skill = SkillSchema.safeParse(named ?? undefined).data ?? "mining";
  const hash = location.hash === "" ? "" : `#${location.hash}`;
  return {
    board,
    skill,
    /** The address names no board, so the page is headed by its own name. */
    whole: location.hash === "",
    /** As the address is written, so its link is the one marked current. */
    current: `${location.pathname}${location.searchStr}${hash}`,
  };
}
