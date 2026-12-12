/**
 * Per-provider commander launch arguments for a lease's model tier and
 * effort. The lease carries the tier (`flagship`) and effort (`high`) from
 * the Hub flags; this table maps them to each provider CLI's own flags,
 * which Brim passes verbatim after the wrapper's default flags.
 *
 * Model IDs drift as providers ship new flagships. Where a CLI offers a
 * stable flagship alias (`opus`), use it; where it does not, pin the
 * current flagship ID and update it here when it retires. A provider with
 * no pinned model launches with its configured default.
 */
export const DEFAULT_MODEL_TIER = "flagship";
export const DEFAULT_EFFORT = "high";

type LaunchSpec = {
  /** Provider CLI args for the tier/effort, inserted before the task. */
  readonly args: (effort: string) => readonly string[];
};

/** Antigravity's Gemini model IDs encode their own effort variant. */
const ANTIGRAVITY_FLAGSHIP: Readonly<Record<string, string>> = {
  low: "gemini-4-neon-low",
  medium: "gemini-4-neon-medium",
  high: "gemini-4-neon-high",
  xhigh: "gemini-4-neon-xhigh",
  max: "gemini-4-neon-xhigh",
};

const LAUNCH_SPECS: Readonly<Record<string, LaunchSpec>> = {
  "claude-code": {
    args: (effort) => ["--model", "opus", "--effort", effort],
  },
  codex: {
    args: (effort) => [
      "--model",
      "gpt-6.2-sol",
      "-c",
      `model_reasoning_effort="${effort}"`,
    ],
  },
  antigravity: {
    args: (effort) => [
      "--model",
      ANTIGRAVITY_FLAGSHIP[effort] ?? "gemini-4-neon-high",
    ],
  },
  grok: {
    args: (effort) => ["-m", "grok-4.7", "--reasoning-effort", effort],
  },
  cursor: {
    // Cursor's model IDs encode effort; flagship Sol at extra-high.
    args: () => ["--model", "gpt-5.6-sol-xhigh"],
  },
  kimi: {
    // No stable flagship alias or effort flag: use the configured default.
    args: () => [],
  },
  muse: {
    args: (effort) => ["--reasoning-effort", effort],
  },
};

/**
 * CLI args that launch `provider` at the lease's tier/effort. Unknown
 * providers and tiers launch with the provider's own defaults (no args),
 * so a future Hub flag value never breaks dispatch on an older toolkit.
 */
export function commanderLaunchArgs(
  provider: string,
  modelTier: string | undefined,
  effort: string | undefined,
): readonly string[] {
  if ((modelTier ?? DEFAULT_MODEL_TIER) !== DEFAULT_MODEL_TIER) return [];
  const spec = LAUNCH_SPECS[provider];
  return spec === undefined ? [] : spec.args(effort ?? DEFAULT_EFFORT);
}

/** Human label for the timeline, e.g. `opus/high` is provider-specific. */
export function launchSpecLabel(
  provider: string,
  modelTier: string | undefined,
  effort: string | undefined,
): string {
  const args = commanderLaunchArgs(provider, modelTier, effort);
  return args.length === 0
    ? `${provider} defaults`
    : `${provider} ${args.join(" ")}`;
}
