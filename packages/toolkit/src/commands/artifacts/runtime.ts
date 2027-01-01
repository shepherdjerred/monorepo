import type { Actor } from "@shepherdjerred/artifacts/contract";
import { detectArtifactsActor } from "#lib/artifacts/actor.ts";
import {
  createArtifactsClient,
  type ArtifactsClient,
} from "#lib/artifacts/client.ts";
import { usageError } from "#lib/artifacts/errors.ts";
import type { UploadRuntime } from "#lib/artifacts/upload.ts";
import type { WaitOptions } from "#lib/artifacts/wait.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";

/** Where a command writes. Stdout resolves once the bytes are flushed. */
export type Io = {
  stdout: (text: string) => Promise<void>;
  stderr: (text: string) => void;
};

export const processIo: Io = {
  stdout: (text) =>
    new Promise<void>((resolve, reject) => {
      process.stdout.write(text, (error) => {
        if (error === null || error === undefined) resolve();
        else reject(error);
      });
    }),
  stderr: (text) => {
    process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
  },
};

export type ConnectOptions = {
  url?: string | undefined;
  /** Mutations and waits need an identity; reads send one only when available. */
  actor: "required" | "optional";
};

/** Everything a command touches outside its arguments, so tests can replace it. */
export type Runtime = {
  io: Io;
  env: Readonly<Record<string, string | undefined>>;
  now: () => Date;
  /** The worktree or directory used to name default boards. */
  workspace: string;
  connect: (options: ConnectOptions) => Promise<ArtifactsClient>;
  stdin: () => Promise<string>;
  /** Aborted by SIGINT or SIGTERM. */
  signal?: AbortSignal | undefined;
  /** 130 or 143, whichever signal arrived. */
  interruptExit?: (() => number) | undefined;
  /** Test overrides for the wait loop and uploads. */
  wait?: Partial<WaitOptions> | undefined;
  upload?: UploadRuntime | undefined;
};

/** Reads send an identity when one can be detected; writes need it. */
export async function resolveActor(
  need: ConnectOptions["actor"],
  name: string,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  detect: (
    env: Readonly<Record<string, string | undefined>>,
    name: string,
  ) => Promise<Actor | null> = detectArtifactsActor,
): Promise<Actor | null> {
  let actor: Actor | null = null;
  let failure: unknown;
  try {
    actor = await detect(env, name);
  } catch (error) {
    failure = error;
  }
  if (actor !== null) return actor;
  if (need === "required") {
    const detail =
      failure instanceof Error && failure.message !== ""
        ? ` (${failure.message})`
        : "";
    throw usageError(
      `No artifacts caller identity detected. Run inside an agent session (CLAUDE_CODE_SESSION_ID or CODEX_THREAD_ID) or set TRACKER_ACTOR_KEY and TRACKER_ACTOR_KIND (matching \`toolkit tracker whoami\`)${detail}.`,
    );
  }
  return null;
}

export async function defaultConnect(
  options: ConnectOptions,
): Promise<ArtifactsClient> {
  const config = await loadToolkitConfig();
  const baseUrl = options.url ?? (await config.value("artifactsUrl"));
  const name = await config.value("trackerActorName");
  return createArtifactsClient({
    baseUrl,
    token: Bun.env["ARTIFACTS_ASSISTANT_TOKEN"],
    actor: await resolveActor(options.actor, name),
  });
}

export function defaultRuntime(
  extra: Pick<Runtime, "signal" | "interruptExit"> = {},
): Runtime {
  return {
    io: processIo,
    env: Bun.env,
    now: () => new Date(),
    workspace: process.cwd(),
    connect: defaultConnect,
    stdin: () => Bun.stdin.text(),
    ...extra,
  };
}
