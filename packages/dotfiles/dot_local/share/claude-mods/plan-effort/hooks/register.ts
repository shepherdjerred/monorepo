// A Claude Code mod: plan mode thinks at extra-high effort, and the first
// request after the plan is approved is back at the session's own effort.
// Claude Code has no setting for this. These types are the part of its mod API
// used here; `claude plugin validate` checks the module against the real one.

type Step = {
  readonly agentId?: string;
  readonly effort?: string | number;
};
type Engine = {
  readonly state: {
    readonly get: (ref: {
      plugin: "engine";
      key: "mode";
    }) => Promise<{ value?: string | undefined }>;
  };
};
type Next = (step: Step) => AsyncGenerator<unknown, unknown>;
type StepHook = (
  engine: Engine,
  step: Step,
  next: Next,
) => AsyncGenerator<unknown, unknown>;

async function inPlanMode(engine: Engine): Promise<boolean> {
  const mode = await engine.state.get({ plugin: "engine", key: "mode" });
  return mode.value === "plan";
}

export function register(on: (event: "turn.step", hook: StepHook) => void) {
  on("turn.step", async function* (engine, step, next) {
    // A sub-agent keeps the effort it was given, a model without effort takes
    // none, and `max` is already higher.
    const raises =
      step.agentId === undefined &&
      step.effort !== undefined &&
      step.effort !== "max" &&
      (await inPlanMode(engine));
    return yield* next(raises ? { ...step, effort: "xhigh" } : step);
  });
}
