import { resolveErrorsDsn } from "@shepherdjerred/bugsink-config/server";

/**
 * The environment's Errors DSN, else the one baked into the game. Setting
 * either variable to a blank value disables reporting instead of selecting the
 * baked DSN; the Docker smoke test relies on that.
 */
export function gameErrorsDsn(
  baked: string,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string {
  const declared =
    env["ERRORS_DSN"] !== undefined || env["BUGSINK_DSN"] !== undefined;
  return resolveErrorsDsn(env) ?? (declared ? "" : baked);
}
