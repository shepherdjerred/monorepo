import { queryLeaderboard } from "@shepherdjerred/storm-stats/server/queries/leaderboards/board.ts";
import {
  BoardIdSchema,
  LEADERBOARDS_API,
  SkillSchema,
} from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import type { NextRead } from "./read.ts";

export const leaderboardsReads: readonly NextRead[] = [
  {
    path: LEADERBOARDS_API,
    read: ({ db, now, params, query }) => {
      const board = BoardIdSchema.safeParse(params["board"]);
      if (!board.success) return { status: 404, error: "No such leaderboard" };
      const skill = SkillSchema.safeParse(query.get("skill") ?? undefined);
      if (!skill.success) return { status: 400, error: "No such skill" };
      return {
        status: 200,
        body: queryLeaderboard(db, now, board.data, skill.data),
      };
    },
  },
];
