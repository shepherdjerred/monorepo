/** Stage keys the API and the step executor share (T3). */

/**
 * The stage key of a frozen recipe step. Stage keys double as native Job
 * stage keys, so they are lower-case words joined by hyphens:
 * `step-<kind>` and `test-<suite>`.
 */
export function stepStageKey(prefix: "step" | "test", name: string): string {
  const key = `${prefix}-${name.toLowerCase().replaceAll(/[^a-z0-9-]+/gu, "-")}`;
  if (!/^[a-z0-9-]{1,64}$/u.test(key))
    throw new Error(`Step ${name} has no valid stage key`);
  return key;
}

/** A compound sub-recipe's step key: unique across sub-recipes, still a Job stage key (T3). */
export function subRecipeStageKey(index: number, key: string): string {
  const prefixed = `sub${String(index + 1)}-${key}`;
  if (!/^[a-z0-9-]{1,64}$/u.test(prefixed))
    throw new Error(`Sub-recipe step key ${prefixed} is not a stage key`);
  return prefixed;
}

/** The stage a human approval of a model tofu deployment's saved plan settles. */
export const PLAN_APPROVAL_STAGE_KEY = "approve/plan";

/** A model tofu recipe's plan step. */
const PLAN_STEP_KEY = stepStageKey("step", "plan");

/** The approve step's stage, which runs while a saved plan waits on its decision. */
export const APPROVE_STEP_KEY = stepStageKey("step", "approve");

/** The attestation step's stage, which runs while an operator-run deployment waits on attestations. */
export const ATTESTATION_STEP_KEY = stepStageKey("step", "attestation");

/** The stage an operator attestation of a declared operator-run stage settles. */
export function attestationStageKey(stage: string): string {
  return `attest/${stage}`;
}

/**
 * Read-only gate steps that park a release on an external condition before
 * its restarting sync: nobody connected, no stream playing. While one runs,
 * the executor only re-reads that condition, which may hold indefinitely.
 */
export const EXTERNAL_CONDITION_STEP_KINDS = [
  "players-offline",
  "stream-idle",
] as const;

/** The gates' top-level stage keys, `step-<kind>`. */
export const EXTERNAL_CONDITION_STEP_KEYS = EXTERNAL_CONDITION_STEP_KINDS.map(
  (kind) => stepStageKey("step", kind),
);

const EXTERNAL_CONDITION_STAGE_KEY = new RegExp(
  `^(?:sub[1-9]\\d*-)?(?:${EXTERNAL_CONDITION_STEP_KEYS.join("|")})$`,
  "u",
);

/** Whether a stage is an external-condition gate's, at the top level or in a compound sub-recipe. */
export function isExternalConditionStageKey(key: string): boolean {
  return EXTERNAL_CONDITION_STAGE_KEY.test(key);
}

/**
 * Pure mirror of `AWAITING_HUMAN_GATE`: a running deployment parked solely on
 * a human saved-plan decision or an operator-run attestation gate, with no
 * active in-cluster step running.
 */
export function isAwaitingHumanGate(detail: {
  status: string;
  stages: readonly { key: string; status: string }[];
}): boolean {
  if (detail.status !== "running") return false;
  const runningKeys = detail.stages
    .filter((stage) => stage.status === "running")
    .map((stage) => stage.key);
  if (runningKeys.length !== 1) return false;
  const [only] = runningKeys;
  if (only === ATTESTATION_STEP_KEY) return true;
  if (only !== APPROVE_STEP_KEY) return false;
  return !detail.stages.some(
    (stage) =>
      stage.key === PLAN_APPROVAL_STAGE_KEY &&
      (stage.status === "succeeded" || stage.status === "failed"),
  );
}

/**
 * Whether a stopped deployment may still be changing something: it has a
 * running stage that is not known to be effect-free. A gate only reads its
 * condition, and an approve step only waits on a decision. A tofu plan reads
 * the target; its Job may outlive the deployment, holding the stack's state
 * lock until it exits, but changes nothing. Any other stage counts as live.
 */
export function mayHaveLiveMutation(
  definition: { readonly kind: string },
  stages: readonly { key: string; status: string }[],
): boolean {
  return stages.some(
    ({ key, status }) =>
      status === "running" &&
      !isExternalConditionStageKey(key) &&
      !(
        definition.kind === "tofu" &&
        (key === PLAN_STEP_KEY || key === APPROVE_STEP_KEY)
      ),
  );
}
