import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { type ProcessEnv, readProcessEnv } from "#config";

export const PROTOCOL_VERSION = 1;

export const BrowserDirectorySchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      path.isAbsolute(value) &&
      path.normalize(value) === value &&
      value !== path.parse(value).root,
    "Browser directory must be a normalized absolute path",
  );

export function resolveBrowserDirectory(
  env: ProcessEnv = readProcessEnv(),
  homeDir: string = os.homedir(),
): string {
  const override = env["TOOLKIT_BROWSER_DIRECTORY"];
  const raw =
    override !== undefined && override.trim().length > 0
      ? override.trim()
      : path.join(homeDir, ".toolkit", "browser");
  return BrowserDirectorySchema.parse(path.normalize(raw));
}

export type BrowserPaths = {
  readonly rootDir: string;
  readonly socketPath: string;
  readonly statePath: string;
  readonly startLockPath: string;
  readonly logsDir: string;
  readonly profilesDir: string;
  readonly extensionsDir: string;
  readonly browsersDir: string;
  readonly recordingsDir: string;
  readonly reportsDir: string;
  readonly runtimeHintPath: string;
};

export function resolveBrowserPaths(
  env: ProcessEnv = readProcessEnv(),
  homeDir: string = os.homedir(),
): BrowserPaths {
  const rootDir = resolveBrowserDirectory(env, homeDir);
  const socketPath = path.join(rootDir, "daemon.sock");
  return {
    rootDir,
    socketPath,
    statePath: path.join(rootDir, "state.json"),
    startLockPath: `${socketPath}.lock`,
    logsDir: path.join(rootDir, "logs"),
    profilesDir: path.join(rootDir, "profiles"),
    extensionsDir: path.join(rootDir, "extensions"),
    browsersDir: path.join(rootDir, "browsers"),
    recordingsDir: path.join(rootDir, "recordings"),
    reportsDir: path.join(rootDir, "reports"),
    runtimeHintPath: path.join(rootDir, "runtime.json"),
  };
}

export const DAEMON_ENTRY = path.join(
  "packages",
  "browser",
  "src",
  "server",
  "daemon-entry.ts",
);

export const EXTENSIONS_MANIFEST_REL = path.join(
  "packages",
  "browser",
  "extensions.json",
);

export const DEFAULT_DAEMON_TTL_SECONDS = 4 * 60 * 60;
export const DEFAULT_SESSION_TTL_SECONDS = 30 * 60;
export const DEFAULT_PROFILE_IDLE_TTL_SECONDS = 30 * 60;

export const RuntimeHintSchema = z.object({
  repoRoot: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type RuntimeHint = z.infer<typeof RuntimeHintSchema>;
