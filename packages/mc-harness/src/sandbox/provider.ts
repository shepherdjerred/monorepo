import type { SandboxCreateRequest } from "#protocol/ipc.ts";
import type { SandboxRecord } from "./record.ts";

export type Progress = (message: string) => void;

/**
 * Where sandbox servers run: local Docker or the cluster's mc-sandbox
 * namespace. Each provider owns only the records of its own kind.
 */
export type SandboxProvider = {
  readonly kind: SandboxRecord["provider"];
  /** Fails loudly when the backend (daemon, cluster access) is unavailable. */
  preflight: () => Promise<void>;
  create: (
    request: SandboxCreateRequest,
    progress: Progress,
  ) => Promise<SandboxRecord>;
  /** Persisted sandboxes, with status reconciled against the backend. */
  list: () => Promise<SandboxRecord[]>;
  destroy: (id: string) => Promise<void>;
  /** Removes expired, non-kept sandboxes; returns their ids. */
  reap: (now: Date) => Promise<string[]>;
  logs: (record: SandboxRecord, tail: number) => Promise<string[]>;
  sendConsole?: (record: SandboxRecord, command: string) => Promise<void>;
};

export const SANDBOX_CONSOLE_PIPE = "/tmp/mc-harness-console";

export function sandboxConsoleArgs(command: string): string[] {
  return [
    "timeout",
    "10",
    "sh",
    "-c",
    String.raw`test -p "$1" || { echo "Sandbox console pipe is missing; recreate the sandbox" >&2; exit 1; }; printf "%s\n" "$2" > "$1"`,
    "sandbox-console",
    SANDBOX_CONSOLE_PIPE,
    command,
  ];
}

/**
 * What the daemon drives: every provider at once, routed per sandbox. It
 * preflights a provider itself when a sandbox needs one.
 */
export type SandboxBackend = Omit<SandboxProvider, "kind" | "preflight">;
