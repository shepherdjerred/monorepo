// Cross-provider model tier, effort level, and Plan mode carry-over for
// detached Herdr takeovers.
import type { SessionArtifacts } from "./artifacts.ts";

const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"] as const;
type CanonicalEffort = (typeof EFFORT_ORDER)[number];

const EFFORT_ALIASES: Readonly<Record<string, CanonicalEffort>> = {
  minimal: "low",
  none: "low",
  low: "low",
  medium: "medium",
  med: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
  ultra: "max",
};

const PROVIDER_EFFORTS: Readonly<Record<string, readonly CanonicalEffort[]>> = {
  "claude-code": ["low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh", "max"],
  antigravity: ["low", "medium", "high", "xhigh", "max"],
  grok: ["low", "medium", "high", "xhigh"],
  muse: ["low", "medium", "high", "xhigh", "max"],
};

export type ModelTier = "top" | "mid" | "fast";

export function classifyModelTier(model: string | null): ModelTier | null {
  const m = (model ?? "").trim().toLowerCase();
  if (m === "") return null;
  if (/\b(?:haiku|flash|flash_lite|mini|lite|nano)\b/u.test(m)) return "fast";
  if (/\b(?:sonnet|helium|carbon)\b/u.test(m)) return "mid";
  if (/\b(?:opus|fable|neon|hydrogen|sol|o3|grok-4|orchestrator)\b/u.test(m)) {
    return "top";
  }
  return null;
}

export function normalizeEffort(
  effort: string | null,
  model: string | null,
): CanonicalEffort | null {
  const raw = (effort ?? "").trim().toLowerCase();
  const fromModel =
    /\((low|medium|high|xhigh|max)\)/iu.exec(model ?? "")?.[1]?.toLowerCase() ??
    "";
  const candidate = raw || fromModel;
  return EFFORT_ALIASES[candidate] ?? null;
}

function nearestEffort(
  effort: CanonicalEffort,
  provider: string,
): CanonicalEffort | null {
  const supported = PROVIDER_EFFORTS[provider];
  if (supported === undefined || supported.length === 0) return null;
  if (supported.includes(effort)) return effort;
  const idx = EFFORT_ORDER.indexOf(effort);
  for (let d = 1; d < EFFORT_ORDER.length; d++) {
    const lower = EFFORT_ORDER[idx - d];
    if (lower !== undefined && supported.includes(lower)) return lower;
    const upper = EFFORT_ORDER[idx + d];
    if (upper !== undefined && supported.includes(upper)) return upper;
  }
  return supported[0] ?? null;
}

function modelFlagForTier(
  provider: string,
  tier: ModelTier,
): readonly string[] {
  if (tier === "top") return [];
  if (provider === "claude-code") {
    return ["--model", tier === "fast" ? "haiku" : "sonnet"];
  }
  if (provider === "antigravity") {
    return ["--model", tier === "fast" ? "flash" : "gemini-helium"];
  }
  return [];
}

function effortFlagFor(
  provider: string,
  effort: CanonicalEffort,
): readonly string[] {
  if (provider === "codex") {
    return ["-c", `model_reasoning_effort="${effort}"`];
  }
  return ["--effort", effort];
}

function hasAnyFlag(
  args: readonly string[],
  flags: readonly string[],
): boolean {
  return args.some((a) => flags.some((f) => a === f || a.startsWith(`${f}=`)));
}

export type CarryOverResult = {
  readonly extraArgs: readonly string[];
  readonly extraEnv: Readonly<Record<string, string>>;
  readonly safe: boolean;
};

function applyPlanModeCarryOver(
  targetProvider: string,
  hasModel: boolean,
  extraArgs: string[],
): boolean {
  switch (targetProvider) {
    case "claude-code":
      extraArgs.push(
        "--permission-mode",
        "plan",
        "--allow-dangerously-skip-permissions",
      );
      return true;
    case "antigravity":
      extraArgs.push("--mode", "plan");
      if (!hasModel) extraArgs.push("--model", "gemini-pro-orchestrator-neon");
      return true;
    case "grok":
      extraArgs.push("--permission-mode", "plan");
      return true;
    default:
      return false;
  }
}

export function resolveCarryOver(params: {
  readonly artifacts: SessionArtifacts | null;
  readonly targetProvider: string;
  readonly existingArgs: readonly string[];
  readonly existingSafe: boolean;
}): CarryOverResult {
  const { artifacts, targetProvider, existingArgs, existingSafe } = params;
  if (artifacts === null) {
    return { extraArgs: [], extraEnv: {}, safe: existingSafe };
  }
  const extraArgs: string[] = [];
  const extraEnv: Record<string, string> = {};
  let safe = existingSafe;

  const hasMode = hasAnyFlag(existingArgs, ["--permission-mode", "--mode"]);
  const hasModel = hasAnyFlag(existingArgs, ["--model", "-m"]);
  const hasEffort =
    hasAnyFlag(existingArgs, ["--effort"]) ||
    existingArgs.some((a) => a.includes("model_reasoning_effort"));

  if (
    !hasMode &&
    artifacts.planMode &&
    applyPlanModeCarryOver(targetProvider, hasModel, extraArgs)
  ) {
    safe = true;
  }

  const tier = classifyModelTier(artifacts.model);
  if (tier !== null && !hasModel && !extraArgs.includes("--model")) {
    extraArgs.push(...modelFlagForTier(targetProvider, tier));
  }

  const sourceEffort = normalizeEffort(artifacts.effort, artifacts.model);
  if (sourceEffort !== null && !hasEffort) {
    const mapped = nearestEffort(sourceEffort, targetProvider);
    const agyFixedModel =
      targetProvider === "antigravity" &&
      (hasModel || extraArgs.includes("--model"));
    if (mapped !== null && !agyFixedModel) {
      extraArgs.push(...effortFlagFor(targetProvider, mapped));
      extraEnv["AGENT_EFFORT"] = mapped;
    }
  }

  return { extraArgs, extraEnv, safe };
}

export function applyCarryOverToRequest<
  T extends {
    readonly provider: string;
    readonly agentArgs: readonly string[];
    readonly agentEnv?: Readonly<Record<string, string>>;
    readonly safe: boolean;
  },
>(req: T, artifacts: SessionArtifacts | null | undefined): T {
  const co = resolveCarryOver({
    artifacts: artifacts ?? null,
    targetProvider: req.provider,
    existingArgs: req.agentArgs,
    existingSafe: req.safe,
  });
  if (
    co.extraArgs.length === 0 &&
    Object.keys(co.extraEnv).length === 0 &&
    co.safe === req.safe
  ) {
    return req;
  }
  const mergedEnv = { ...co.extraEnv, ...req.agentEnv };
  return {
    ...req,
    agentArgs: [...req.agentArgs, ...co.extraArgs],
    ...(Object.keys(mergedEnv).length > 0 ? { agentEnv: mergedEnv } : {}),
    safe: co.safe,
  };
}
