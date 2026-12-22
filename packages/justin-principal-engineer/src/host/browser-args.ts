import os from "node:os";
import path from "node:path";

const FORWARDED_BROWSER_ENV_KEYS = [
  "BROWSER_URL",
  "BROWSER_TOKEN",
  "PINCHTAB_BASE_URL",
  "PINCHTAB_TOKEN",
  "PINCHTAB_PROFILE",
] as const;

export function buildBrowserContainerConfig(): {
  readonly dockerArgs: string[];
  readonly env: Record<string, string>;
} {
  const dockerArgs: string[] = [];
  const env: Record<string, string> = {};
  for (const name of FORWARDED_BROWSER_ENV_KEYS) {
    const value = Bun.env[name];
    if (value !== undefined) {
      dockerArgs.push("--env", name);
      env[name] = value;
    }
  }
  const browserDir =
    Bun.env["TOOLKIT_BROWSER_DIR"] ??
    path.join(os.homedir(), ".toolkit", "browser");
  dockerArgs.push(
    "--volume",
    `${browserDir}:/root/.toolkit/browser`,
    "--env",
    "TOOLKIT_BROWSER_DIR=/root/.toolkit/browser",
    "--env",
    "TOOLKIT_BROWSER_REPO_ROOT=/trusted",
  );
  const pinchtabConfig = Bun.env["PINCHTAB_CONFIG"];
  if (pinchtabConfig !== undefined) {
    dockerArgs.push(
      "--volume",
      `${pinchtabConfig}:/root/.pinchtab/config.json:ro`,
      "--env",
      "PINCHTAB_CONFIG=/root/.pinchtab/config.json",
    );
  }
  return { dockerArgs, env };
}
