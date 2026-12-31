import {
  TOWNS_API_PATH,
  TOWN_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { loadTowns } from "@shepherdjerred/storm-stats/server/queries/towns/directory.ts";
import { loadTown } from "@shepherdjerred/storm-stats/server/queries/towns/town.ts";
import type { NextRead } from "./read.ts";

export const townsReads: readonly NextRead[] = [
  {
    path: TOWNS_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadTowns(db, now) }),
  },
  {
    path: TOWN_API_PATH,
    read: ({ db, params }) => {
      const { name } = params;
      return name === undefined
        ? { status: 400, error: "A town name is needed" }
        : { status: 200, body: loadTown(db, name) };
    },
  },
];
