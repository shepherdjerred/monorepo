import type { DataFiles } from "#src/files/data-files.ts";
import type { LiveService } from "#src/live/service.ts";
import type { SandboxBackend } from "#sandbox/provider.ts";
import type { Target } from "#src/target.ts";
import type { ClientManager } from "./clients.ts";

export type DaemonContext = {
  provider: SandboxBackend;
  /** Live minecraft-tsmc (`--target live`). */
  live: LiveService;
  /** Resolves a ready sandbox to a target; throws DaemonError(404) otherwise. */
  target: (id: string) => Promise<Target>;
  /** Real Minecraft clients joined to sandboxes (`toolkit mc client`). */
  clients: ClientManager;
  /** A sandbox's or live's /data, read-only; needs no bridge token. */
  files: (id: string) => Promise<DataFiles>;
  startedAt: string;
  ttlSeconds: number;
  repoRoot: string;
  lastActivity: number;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  onRequestError?: (error: unknown) => void;
};

export type TargetCall = {
  ctx: DaemonContext;
  url: URL;
  request: Request;
  target: Target;
  action: string;
};
