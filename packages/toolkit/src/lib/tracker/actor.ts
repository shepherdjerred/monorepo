import { hostname } from "node:os";
import {
  buildAgentEnvelope,
  detectEffort,
  detectHarnessVersion,
  detectNativeSession,
  detectSessionFile,
  isAgentEnvironment as detectIsAgentEnvironment,
  normalizeMachineId,
  type AgentDetectionContext,
} from "@shepherdjerred/agent-identity/detect";
import type { AgentEnvelope } from "@shepherdjerred/agent-identity/schema";
import {
  ActorSchema,
  type ActorEnvelope,
} from "@shepherdjerred/tracker/contract";

export type ActorEnvironment = Readonly<Record<string, string | undefined>>;

export type ActorContext = {
  interactive: boolean;
  name: string;
  cwd: string;
  hostname: string;
  platform?: string;
  machineId?: string;
  branch?: string;
  worktree?: string;
  repoHead?: string;
  model?: string;
  effort?: string;
  sessionFile?: string;
};

export function isAgentEnvironment(env: ActorEnvironment): boolean {
  return detectIsAgentEnvironment(env);
}

/**
 * Builds the canonical `AgentEnvelope` (including `effort`, `sessionFile`,
 * `machineId`, `launchId`, and real `harnessVersion`).
 */
export function detectAgentEnvelope(
  env: ActorEnvironment,
  context: ActorContext,
): AgentEnvelope {
  const detectionContext: AgentDetectionContext = {
    interactive: context.interactive,
    name: context.name,
    cwd: context.cwd,
    hostname: context.hostname,
    platform: context.platform,
    machineId: context.machineId,
    branch: context.branch,
    worktree: context.worktree,
    repoHead: context.repoHead,
    model: context.model,
    effort: context.effort ?? detectEffort(env),
    sessionFile: context.sessionFile ?? detectSessionFile(env),
  };
  try {
    return buildAgentEnvelope({ env, context: detectionContext });
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      error.message === "Agent sessions cannot use a human actor identity"
    ) {
      throw new Error(
        "Agent sessions cannot use a human Tracker actor identity",
        { cause: error },
      );
    }
    throw error;
  }
}

/** No process IDs or shared "unknown" sessions: resumed native sessions keep their identity. */
export function detectActor(
  env: ActorEnvironment,
  context: ActorContext,
): ActorEnvelope {
  const envelope = detectAgentEnvelope(env, context);
  return ActorSchema.parse(envelope);
}

export function nativeSession(env: ActorEnvironment) {
  return detectNativeSession(env);
}

export function harnessVersion(env: ActorEnvironment): string | undefined {
  return detectHarnessVersion(env);
}

function gitValue(args: string[], cwd: string): string | undefined {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  return result.exitCode === 0
    ? result.stdout.toString().trim() || undefined
    : undefined;
}

function tryNormalizeMachineId(host: string): string | undefined {
  try {
    return normalizeMachineId(host);
  } catch {
    return undefined;
  }
}

export function actorContext(name: string): ActorContext {
  const cwd = process.cwd();
  const host = hostname();
  const machineId = tryNormalizeMachineId(host);
  const branch = gitValue(["branch", "--show-current"], cwd);
  const worktree = gitValue(["rev-parse", "--show-toplevel"], cwd);
  const repoHead = gitValue(["rev-parse", "HEAD"], cwd);
  return {
    name,
    cwd,
    hostname: host,
    platform: process.platform,
    interactive: process.stdin.isTTY,
    ...(machineId === undefined ? {} : { machineId }),
    ...(branch === undefined ? {} : { branch }),
    ...(worktree === undefined ? {} : { worktree }),
    ...(repoHead === undefined ? {} : { repoHead }),
  };
}
