import type { Database } from "#infrastructure/database.ts";
import {
  CAPACITY_ROLES,
  type CapacityRole,
  type CapacitySampleActivityResult,
  type CapacitySampleResult,
} from "#shared/capacity/contract.ts";
import { createCapacityRootIO, type CapacityRootIO } from "./io.ts";
import { checkpoint, type CapacityExecution } from "./execution.ts";

type CapacityFileContext = {
  db: Database;
  enabled: () => Promise<boolean>;
  roots: Record<CapacityRole, string>;
  io?: CapacityRootIO;
};

async function persistSample(
  db: Database,
  role: CapacityRole,
  result: CapacitySampleResult,
) {
  const completedAt = new Date();
  const data =
    result.status === "observed"
      ? {
          outcome: "observed",
          reason: null,
          observedAt: new Date(result.observedAt),
          completedAt,
          totalBytes: result.totalBytes,
          availableBytes: result.availableBytes,
        }
      : {
          outcome: "unavailable",
          reason: result.reason,
          observedAt: null,
          completedAt,
          totalBytes: null,
          availableBytes: null,
        };
  await db.mediaCapacityObservation.upsert({
    where: { role },
    create: { role, ...data },
    update: data,
  });
}

export function resolveCapacityFileRoots(roots: {
  movies: { library: string; downloads: string };
  tv: { library: string; downloads: string };
}): Record<CapacityRole, string> {
  if (roots.movies.downloads !== roots.tv.downloads) {
    throw new Error(
      `Capacity observation requires matching movies and tv download roots, got "${roots.movies.downloads}" and "${roots.tv.downloads}"`,
    );
  }
  return {
    movies: roots.movies.library,
    tv: roots.tv.library,
    downloads: roots.movies.downloads,
  };
}

export function createCapacityFileProducer(context: CapacityFileContext) {
  const io =
    context.io ??
    createCapacityRootIO({ resolve: (role) => context.roots[role] });
  return async (
    execution: CapacityExecution,
  ): Promise<CapacitySampleActivityResult> => {
    await checkpoint(execution);
    if (!(await context.enabled()))
      return { status: "disabled", sampled: 0, unavailable: 0 };
    let sampled = 0;
    let unavailable = 0;
    for (const role of CAPACITY_ROLES) {
      await checkpoint(execution);
      const result = await io.sample(role, execution);
      await checkpoint(execution);
      await persistSample(context.db, role, result);
      if (result.status === "observed") sampled++;
      else unavailable++;
    }
    return { status: "completed", sampled, unavailable };
  };
}
