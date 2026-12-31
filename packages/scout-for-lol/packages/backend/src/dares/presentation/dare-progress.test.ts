import { deriveDareProgress } from "#src/dares/presentation/dare-progress.ts";
import {
  DareSqlCompilationSchema,
  DareSqlEvidenceSchema,
  type DareSqlCompilation,
  type DareSqlEvidence,
} from "@scout-for-lol/data";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { describe, expect, test } from "vitest";

const MATCH_NA1_9100000000 = RiotMatchIdSchema.parse("NA1_9100000000");
const MATCH_NA1_9100000010 = RiotMatchIdSchema.parse("NA1_9100000010");
const MATCH_NA1_9100000040 = RiotMatchIdSchema.parse("NA1_9100000040");

const QUERY_HASH = "a".repeat(64);

function compilation(
  gameSet: string,
  activation?: DareSqlCompilation["activation"],
): DareSqlCompilation {
  return DareSqlCompilationSchema.parse({
    compilerVersion: "dare-scoutql-3",
    canonicalSql: "SELECT FALSE AS achieved",
    immutableAst: "{}",
    queryHash: QUERY_HASH,
    maxEligibleGames: 10,
    facts: {
      cteCount: 1,
      joinedRelations: 0,
      predicates: 0,
      maxExpressionDepth: 1,
      physicalSources: ["match_participants"],
      functions: [],
      targetKeys: ["T1"],
    },
    resultStructure: {
      gameSets: [
        {
          name: gameSet,
          targetDependencies: ["T1"],
          projectionColumns: [],
        },
      ],
    },
    finality: "deadline_only",
    competition: { kind: "standard" },
    activation: activation ?? { kind: "immediate" },
  });
}

function result(
  matchId: RiotMatchId,
  gameEndAt: string,
  matched: boolean,
  gameSet: string,
): DareSqlEvidence["results"][number] {
  return {
    gameSet,
    matchId,
    gameEndAt,
    matched,
    projections: {},
    targetDependencies: ["T1"],
  };
}

function evidence(input: {
  matchId: RiotMatchId;
  gameEndAt: string;
  results: DareSqlEvidence["results"];
  achieved?: boolean;
  improvement?: DareSqlEvidence["improvement"];
  rank?: DareSqlEvidence["rank"];
}) {
  const evaluated = DareSqlEvidenceSchema.parse({
    achieved: input.achieved ?? false,
    results: input.results,
    targetDependencies: ["T1"],
    coverage: "not_required",
    sourceMatchIds: input.results.map((row) => row.matchId),
    queryHash: QUERY_HASH,
    improvement: input.improvement,
    rank: input.rank,
  });
  return {
    matchId: input.matchId,
    gameEndAt: new Date(input.gameEndAt),
    evaluationOutput: JSON.stringify(evaluated),
    sourceReferences: JSON.stringify(
      input.results.map((row) => ({ matchId: row.matchId })),
    ),
    coverageState: "not_required",
  };
}

const GOLD_II = {
  division: 2 as const,
  tier: "gold" as const,
  lp: 12,
  wins: 40,
  losses: 38,
};

function rankProgress(
  goal: Extract<DareSqlCompilation["activation"], { kind: "rank" }>["goal"],
  matchId: RiotMatchId,
  normalizedDelta: number | null = 0,
) {
  return deriveDareProgress({
    compilation: compilation("solo_games", {
      kind: "rank",
      queue: "solo",
      goal,
    }),
    evidence: [
      evidence({
        matchId,
        gameEndAt: "2026-09-01T00:00:00.000Z",
        results: [],
        rank: {
          queue: "solo",
          targets: [
            {
              targetKey: "T1",
              baseline: GOLD_II,
              current: GOLD_II,
              normalizedDelta,
              goalMet: false,
            },
          ],
        },
      }),
    ],
    targetKeys: ["T1"],
    final: false,
    finalityReason: "in_progress",
  });
}

describe("Dare progress", () => {
  test("uses the persisted terminal result when no deadline evidence row exists", () => {
    const progress = deriveDareProgress({
      compilation: compilation("wins"),
      evidence: [],
      targetKeys: ["T1"],
      final: true,
      finalityReason: "achieved",
      settledValue: true,
    });
    expect(progress).toMatchObject({
      value: true,
      final: true,
      summary: "Dare achieved.",
    });
  });

  test("does not report an eligible miss as material SQL progress", () => {
    const firstAt = "2026-09-01T00:00:00.000Z";
    const secondAt = "2026-09-02T00:00:00.000Z";
    const first = result(MATCH_NA1_9100000000, firstAt, true, "wins");
    const miss = result(MATCH_NA1_9100000010, secondAt, false, "wins");
    const progress = deriveDareProgress({
      compilation: compilation("wins"),
      evidence: [
        evidence({
          matchId: MATCH_NA1_9100000000,
          gameEndAt: firstAt,
          results: [first],
        }),
        evidence({
          matchId: MATCH_NA1_9100000010,
          gameEndAt: secondAt,
          results: [first, miss],
        }),
      ],
      targetKeys: ["T1"],
      final: false,
      finalityReason: "reversible",
    });
    expect(progress).toMatchObject({ matchedGames: 1, eligibleGames: 2 });
    expect(progress.latestMaterialChange).toBeNull();
  });

  test("shows an eligible streak miss as a regression", () => {
    const firstAt = "2026-09-01T00:00:00.000Z";
    const secondAt = "2026-09-02T00:00:00.000Z";
    const first = result(MATCH_NA1_9100000000, firstAt, true, "winning_streak");
    const miss = result(
      MATCH_NA1_9100000010,
      secondAt,
      false,
      "winning_streak",
    );
    const progress = deriveDareProgress({
      compilation: compilation("winning_streak"),
      evidence: [
        evidence({
          matchId: MATCH_NA1_9100000000,
          gameEndAt: firstAt,
          results: [first],
        }),
        evidence({
          matchId: MATCH_NA1_9100000010,
          gameEndAt: secondAt,
          results: [first, miss],
        }),
      ],
      targetKeys: ["T1"],
      final: false,
      finalityReason: "reversible",
    });
    expect(progress.conditions[0]).toMatchObject({
      kind: "streak",
      current: 0,
    });
    expect(progress.latestMaterialChange).toMatchObject({
      kind: "regression",
      matchId: MATCH_NA1_9100000010,
    });
  });

  test("suppresses a personal-best attempt that does not set a new best", () => {
    const activation: DareSqlCompilation["activation"] = {
      kind: "improvement",
      targetKey: "T1",
      gameSet: "attempts",
      projection: "kills",
      aggregation: "maximum",
      direction: "higher",
      window: { kind: "last_games", count: 3 },
      goal: { kind: "personal_best" },
    };
    const firstAt = "2026-09-01T00:00:00.000Z";
    const secondAt = "2026-09-02T00:00:00.000Z";
    const firstImprovement = {
      targetKey: "T1",
      baselineValue: 10,
      currentValue: 12,
      bestAttempt: 12,
      targetValue: 10,
      sampleCount: 1,
      sourceMatchIds: [MATCH_NA1_9100000000],
      goalMet: true,
    };
    const progress = deriveDareProgress({
      compilation: compilation("attempts", activation),
      evidence: [
        evidence({
          matchId: MATCH_NA1_9100000000,
          gameEndAt: firstAt,
          results: [],
          achieved: true,
          improvement: firstImprovement,
        }),
        evidence({
          matchId: MATCH_NA1_9100000040,
          gameEndAt: secondAt,
          results: [],
          achieved: true,
          improvement: {
            ...firstImprovement,
            currentValue: 11,
            sampleCount: 2,
            sourceMatchIds: [MATCH_NA1_9100000000, MATCH_NA1_9100000040],
          },
        }),
      ],
      targetKeys: ["T1"],
      final: false,
      finalityReason: "monotone_success",
    });
    expect(progress.latestMaterialChange).toBeNull();
  });

  test("exposes rank progress as English current and goal ranks", () => {
    expect(
      rankProgress(
        { kind: "reach", tier: "diamond", division: 4 },
        RiotMatchIdSchema.parse("NA1_9100000020"),
      ).conditions,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "rank_progress",
          current: "Gold II, 12LP",
          target: "Diamond IV",
        }),
      ]),
    );
  });

  test("says a new season left no LP gain to compare", () => {
    const progress = rankProgress(
      { kind: "gain", normalizedLp: 50 },
      RiotMatchIdSchema.parse("NA1_9100000040"),
      null,
    );
    expect(progress.summary).toBe(
      "T1: Gold II, 12LP (new ranked season, no LP gain to compare)",
    );
    const condition = progress.conditions.find(
      ({ kind }) => kind === "rank_progress",
    );
    expect(condition).toMatchObject({ remaining: null });
    expect(progress.latestMaterialChange).toMatchObject({ kind: "evidence" });
  });

  test("keeps explicit LP on a reach rank goal", () => {
    expect(
      rankProgress(
        { kind: "reach", tier: "gold", division: 3, lp: 50 },
        RiotMatchIdSchema.parse("NA1_9100000030"),
      ).conditions,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "rank_progress",
          current: "Gold II, 12LP",
          target: "Gold III, 50LP",
        }),
      ]),
    );
  });
});
