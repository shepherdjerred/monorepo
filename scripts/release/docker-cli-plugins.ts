import { stat, symlink } from "node:fs/promises";
import path from "node:path";

/** The CLI plugin directory of the caller's Docker config, where Docker Desktop and OrbStack install buildx. */
export function callerCliPluginsDir(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const home = env["HOME"];
  const config =
    env["DOCKER_CONFIG"] ??
    (home === undefined ? undefined : path.join(home, ".docker"));
  return config === undefined ? undefined : path.join(config, "cli-plugins");
}

/**
 * Links the caller's CLI plugins into an isolated DOCKER_CONFIG. The Docker CLI
 * looks for plugins such as buildx under $DOCKER_CONFIG/cli-plugins, so a
 * fresh config would otherwise lose `docker buildx` on those hosts.
 */
export async function linkCallerCliPlugins(
  env: Readonly<Record<string, string | undefined>>,
  dockerConfigDir: string,
): Promise<void> {
  const source = callerCliPluginsDir(env);
  if (source === undefined) return;
  const info = await stat(source).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  });
  if (info?.isDirectory() === true) {
    await symlink(source, path.join(dockerConfigDir, "cli-plugins"));
  }
}
