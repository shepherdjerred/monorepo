import type { Prisma } from "#generated/prisma/client.ts";
import { EXTERNAL_CONDITION_STEP_KEYS } from "#shared/model/stage-keys.ts";

/**
 * An external-condition gate's stage: `step-<kind>`, or `sub<n>-step-<kind>`
 * in a compound sub-recipe. A sub-recipe's test stage is `sub<n>-test-<suite>`,
 * so one whose suite ends in a gate's key never matches.
 */
const EXTERNAL_CONDITION_STAGE = {
  OR: EXTERNAL_CONDITION_STEP_KEYS.flatMap((key) => [
    { key },
    {
      key: {
        startsWith: "sub",
        endsWith: `-${key}`,
        not: { contains: "-test-" },
      },
    },
  ]),
} satisfies Prisma.StageWhereInput;

/**
 * A running deployment parked solely on a read-only external-condition gate
 * (`players-offline`, `stream-idle`), with no other step running: the
 * executor only re-reads the condition, which may hold indefinitely, and
 * changes nothing until the gate's stage settles. The query mirror of
 * `AWAITING_HUMAN_GATE` for D8's drain.
 */
export const AWAITING_EXTERNAL_CONDITION = {
  status: "running",
  AND: [
    { stages: { some: { ...EXTERNAL_CONDITION_STAGE, status: "running" } } },
    {
      stages: {
        none: { status: "running", NOT: EXTERNAL_CONDITION_STAGE },
      },
    },
  ],
} satisfies Prisma.DeploymentWhereInput;
