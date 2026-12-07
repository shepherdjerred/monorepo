import {
  AgentCostProvenanceSchema,
  AgentEnvelopeSchema,
  type AgentCostProvenance,
  type AgentEnvelope,
  type AgentMetadata,
  type KnownAgentHarness,
} from "./schema.ts";

export type AgentEnvironment = Readonly<Record<string, string | undefined>>;

export type NativeSession = {
  readonly harness: KnownAgentHarness;
  readonly sessionId: string;
};

export type AgentDetectionContext = {
  readonly interactive: boolean;
  readonly name: string;
  readonly cwd: string;
  readonly hostname: string;
  readonly platform?: string | undefined;
  readonly machineId?: string | undefined;
  readonly branch?: string | undefined;
  readonly worktree?: string | undefined;
  readonly repoHead?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly sessionFile?: string | undefined;
  readonly costProvenance?: AgentCostProvenance | undefined;
};

export type BuildAgentEnvelopeOptions = {
  readonly env: AgentEnvironment;
  readonly context: AgentDetectionContext;
};

export const AGENT_ENVIRONMENT_MARKERS = [
  "AI_AGENT",
  "AGENT_CLI",
  "AGENT_LAUNCH_ID",
  "ANTIGRAVITY_AGENT",
  "CLAUDECODE",
  "CODEX_HOME",
  "CURSOR_AGENT",
  "GROK_AGENT",
  "KIMI_AGENT",
  "MUSE_AGENT",
  "HC_AGENT_APP",
] as const;

export const MACHINE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/u;

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function rawNonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

function normalizedPath(value: string | undefined): string | undefined {
  return value?.replaceAll("\\", "/");
}

/**
 * Normalizes a workstation hostname into Brim sync's canonical lowercase
 * machine ID (`[a-z0-9][a-z0-9-]{0,62}`).
 */
export function normalizeMachineId(hostname: string): string {
  const normalized = hostname
    .toLowerCase()
    .replace(/\.local$/u, "")
    .replaceAll(/[^a-z0-9-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 63);
  if (!MACHINE_ID_PATTERN.test(normalized)) {
    throw new Error(`Cannot derive a machine id from hostname "${hostname}".`);
  }
  return normalized;
}

function tryNormalizeMachineId(hostname: string): string | undefined {
  try {
    return normalizeMachineId(hostname);
  } catch {
    return undefined;
  }
}

/**
 * Detects a native harness session from environment variables injected by
 * harness hooks or launchers. Resumed sessions retain the same session ID.
 */
export function detectNativeSession(
  env: AgentEnvironment,
): NativeSession | null {
  const cli = rawNonEmpty(env["AGENT_CLI"]) ?? rawNonEmpty(env["AI_AGENT"]);
  const launchId = rawNonEmpty(env["AGENT_LAUNCH_ID"]);
  const sessions: readonly (readonly [
    KnownAgentHarness,
    string | undefined,
  ])[] = [
    ["codex", rawNonEmpty(env["CODEX_THREAD_ID"])],
    ["claude-code", rawNonEmpty(env["CLAUDE_CODE_SESSION_ID"])],
    ["cursor", rawNonEmpty(env["CURSOR_CONVERSATION_ID"])],
    ["grok", rawNonEmpty(env["GROK_SESSION_ID"])],
    [
      "antigravity",
      rawNonEmpty(env["ANTIGRAVITY_CONVERSATION_ID"]) ??
        rawNonEmpty(env["ANTIGRAVITY_TRAJECTORY_ID"]),
    ],
    ["kimi", rawNonEmpty(env["KIMI_SESSION_ID"])],
    ["muse", rawNonEmpty(env["MUSE_SESSION_ID"])],
    ...(launchId !== undefined && (cli === "kimi" || cli === "muse")
      ? ([[cli, launchId]] as const)
      : []),
  ];
  const preferred =
    rawNonEmpty(env["AGENT_HARNESS"]) ??
    rawNonEmpty(env["TRACKER_ACTOR_HARNESS"]);
  for (const [harness, sessionId] of sessions) {
    if (preferred !== undefined && preferred !== harness) continue;
    if (sessionId !== undefined) return { harness, sessionId };
  }
  if (preferred !== undefined) {
    throw new Error(`Missing native session for ${preferred}`);
  }
  return null;
}

/** Detects configured reasoning/model effort from harness environment variables. */
export function detectEffort(env: AgentEnvironment): string | undefined {
  return (
    nonEmpty(env["AGENT_EFFORT"]) ??
    nonEmpty(env["CLAUDE_CODE_EFFORT"]) ??
    nonEmpty(env["CODEX_REASONING_EFFORT"]) ??
    nonEmpty(env["TRACKER_ACTOR_EFFORT"])
  );
}

/** Detects the session transcript or rollout file path from environment variables. */
export function detectSessionFile(env: AgentEnvironment): string | undefined {
  return (
    nonEmpty(env["AGENT_SESSION_FILE"]) ??
    nonEmpty(env["CLAUDE_TRANSCRIPT_PATH"]) ??
    nonEmpty(env["CODEX_ROLLOUT_PATH"]) ??
    nonEmpty(env["ANTIGRAVITY_TRANSCRIPT_PATH"])
  );
}

/**
 * Reads explicit harness version metadata. Never falls back to `AI_AGENT`,
 * which carries the bare CLI binary name rather than a version string.
 */
export function detectHarnessVersion(
  env: AgentEnvironment,
): string | undefined {
  return nonEmpty(env["AGENT_HARNESS_VERSION"]);
}

function isAgentPresent(
  env: AgentEnvironment,
  session: NativeSession | null,
): boolean {
  return (
    session !== null ||
    AGENT_ENVIRONMENT_MARKERS.some((key) => Boolean(env[key])) ||
    normalizedPath(env["GIT_CONFIG_GLOBAL"])?.endsWith("/agent/gitconfig") ===
      true ||
    normalizedPath(env["GH_CONFIG_DIR"])?.endsWith("/gh-agent") === true
  );
}

/**
 * Returns true whenever the process environment carries an agent session,
 * agent launcher marker, CI flag, or non-human actor kind override.
 */
export function isAgentEnvironment(env: AgentEnvironment): boolean {
  let session: NativeSession | null;
  try {
    session = detectNativeSession(env);
  } catch {
    return true;
  }
  const kind =
    rawNonEmpty(env["AGENT_KIND"]) ?? rawNonEmpty(env["TRACKER_ACTOR_KIND"]);
  return (
    isAgentPresent(env, session) ||
    Boolean(env["CI"]) ||
    kind === "agent" ||
    kind === "runner" ||
    kind === "system"
  );
}

function assertNotHumanInAgentSession(
  agentPresent: boolean,
  key: string | undefined,
  kind: string | undefined,
): void {
  if (
    agentPresent &&
    (kind === "human" || key?.trim().startsWith("human:") === true)
  ) {
    throw new Error("Agent sessions cannot use a human actor identity");
  }
}

function resolveKey(
  explicitKey: string | undefined,
  session: NativeSession | null,
  context: AgentDetectionContext,
): string {
  if (explicitKey !== undefined) return explicitKey;
  return session === null
    ? `human:${context.name.toLowerCase().replaceAll(/\s+/gu, "-")}`
    : `${session.harness}:${session.sessionId}`;
}

function resolveKind(
  explicitKind: string | undefined,
  explicitKey: string | undefined,
  session: NativeSession | null,
): string {
  const kind =
    explicitKind ??
    (explicitKey === undefined
      ? session === null
        ? "human"
        : "agent"
      : undefined);
  if (kind === undefined) {
    throw new Error(
      "Set TRACKER_ACTOR_KIND (or AGENT_KIND) with TRACKER_ACTOR_KEY (or AGENT_KEY) (human, agent, runner, or system)",
    );
  }
  return kind;
}

function parseCostProvenance(
  value: string | undefined,
): AgentCostProvenance | undefined {
  const trimmed = nonEmpty(value);
  if (trimmed === undefined) return undefined;
  return AgentCostProvenanceSchema.parse(trimmed);
}

function buildMetadata(
  env: AgentEnvironment,
  context: AgentDetectionContext,
  session: NativeSession | null,
): AgentMetadata {
  const machineId =
    nonEmpty(context.machineId) ??
    nonEmpty(env["AGENT_MACHINE_ID"]) ??
    tryNormalizeMachineId(context.hostname);
  const metadata: AgentMetadata = {};
  const assign = <K extends keyof AgentMetadata>(
    key: K,
    value: AgentMetadata[K],
  ): void => {
    if (value !== undefined) {
      metadata[key] = value;
    }
  };

  assign("harness", session?.harness);
  assign("harnessVersion", detectHarnessVersion(env));
  assign(
    "model",
    rawNonEmpty(env["AGENT_MODEL"]) ??
      rawNonEmpty(env["TRACKER_ACTOR_MODEL"]) ??
      nonEmpty(context.model),
  );
  assign("effort", detectEffort(env) ?? nonEmpty(context.effort));
  assign("sessionId", session?.sessionId);
  assign(
    "sessionFile",
    nonEmpty(context.sessionFile) ?? detectSessionFile(env),
  );
  assign(
    "sessionLink",
    rawNonEmpty(env["AGENT_SESSION_LINK"]) ??
      rawNonEmpty(env["CLAUDE_CODE_BRIDGE_SESSION_ID"]),
  );
  assign(
    "executable",
    rawNonEmpty(env["AGENT_EXECUTABLE"]) ??
      rawNonEmpty(env["CLAUDE_CODE_EXECPATH"]),
  );
  assign("hostname", rawNonEmpty(context.hostname));
  assign("machineId", machineId);
  assign("platform", nonEmpty(context.platform));
  assign("launchId", rawNonEmpty(env["AGENT_LAUNCH_ID"]));
  assign("branch", rawNonEmpty(context.branch));
  assign("worktree", rawNonEmpty(context.worktree));
  assign("repoHead", rawNonEmpty(context.repoHead));
  assign("cwd", rawNonEmpty(context.cwd));
  assign(
    "herdrCoreId",
    rawNonEmpty(env["HERDR_CORE_ID"]) ?? rawNonEmpty(env["HC_CORE_ID"]),
  );
  assign("hcTerminal", rawNonEmpty(env["HC_TERMINAL_ID"]));
  assign("hcAddress", rawNonEmpty(env["HC_ADDRESS"]));
  assign(
    "herdrSpace",
    rawNonEmpty(env["HERDR_SPACE_ID"]) ?? rawNonEmpty(env["HC_SPACE_ID"]),
  );
  assign(
    "herdrSpaceName",
    rawNonEmpty(env["HERDR_SPACE_NAME"]) ?? rawNonEmpty(env["HC_SPACE_NAME"]),
  );
  assign(
    "herdrTab",
    rawNonEmpty(env["HERDR_TAB_ID"]) ?? rawNonEmpty(env["HC_TAB_ID"]),
  );
  assign(
    "herdrTabName",
    rawNonEmpty(env["HERDR_TAB_NAME"]) ?? rawNonEmpty(env["HC_TAB_NAME"]),
  );
  assign(
    "herdrPane",
    rawNonEmpty(env["HERDR_PANE_ID"]) ?? rawNonEmpty(env["HC_PANE_ID"]),
  );
  assign(
    "parentKey",
    rawNonEmpty(env["AGENT_PARENT_KEY"]) ??
      rawNonEmpty(env["TRACKER_PARENT_ACTOR_KEY"]),
  );
  assign(
    "plan",
    rawNonEmpty(env["AGENT_PLAN"]) ?? rawNonEmpty(env["TRACKER_ACTOR_PLAN"]),
  );
  assign("brimSessionId", rawNonEmpty(env["BRIM_SESSION_ID"]));
  assign(
    "costProvenance",
    context.costProvenance ?? parseCostProvenance(env["AGENT_COST_PROVENANCE"]),
  );

  return metadata;
}

/**
 * Builds and validates an `AgentEnvelope` from injectable environment variables
 * and process context. Fails closed in non-interactive or agent environments
 * that lack a native session ID or explicit key/kind override.
 */
export function buildAgentEnvelope(
  options: BuildAgentEnvelopeOptions,
): AgentEnvelope {
  const { env, context } = options;
  const explicitKey =
    rawNonEmpty(env["AGENT_KEY"]) ?? rawNonEmpty(env["TRACKER_ACTOR_KEY"]);
  const explicitKind =
    rawNonEmpty(env["AGENT_KIND"]) ?? rawNonEmpty(env["TRACKER_ACTOR_KIND"]);
  const session = detectNativeSession(env);
  const agentPresent = isAgentPresent(env, session);

  assertNotHumanInAgentSession(agentPresent, explicitKey, explicitKind);

  if (
    explicitKey === undefined &&
    session === null &&
    (agentPresent || !context.interactive)
  ) {
    throw new Error(
      "Agent identity requires a native session ID or TRACKER_ACTOR_KEY and TRACKER_ACTOR_KIND (or AGENT_KEY and AGENT_KIND). Install the identity hook for this harness.",
    );
  }

  const key = resolveKey(explicitKey, session, context);
  const kind = resolveKind(explicitKind, explicitKey, session);
  assertNotHumanInAgentSession(agentPresent, key, kind);

  const name =
    rawNonEmpty(env["AGENT_NAME"]) ??
    rawNonEmpty(env["TRACKER_ACTOR_NAME"]) ??
    session?.harness ??
    context.name;

  return AgentEnvelopeSchema.parse({
    key,
    kind,
    name,
    metadata: buildMetadata(env, context, session),
  });
}
