import { Context } from "@temporalio/activity";

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export type BrimRefreshTarget = {
  readonly origin: string;
  readonly token: string;
};

/**
 * Resolves the Brim archive sync target, preferring `packages/agents`
 * (`AGENTS_API_URL` + `AGENTS_SCHEDULER_TOKEN`) and falling back to legacy
 * `BRIM_API_URL` + `BRIM_SCHEDULER_TOKEN`.
 */
export function resolveBrimRefreshTarget(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): BrimRefreshTarget {
  const agentsOrigin = nonEmpty(env["AGENTS_API_URL"]);
  const agentsToken = nonEmpty(env["AGENTS_SCHEDULER_TOKEN"]);
  if (agentsOrigin !== undefined && agentsToken !== undefined) {
    return { origin: agentsOrigin, token: agentsToken };
  }
  const brimOrigin = nonEmpty(env["BRIM_API_URL"]);
  const brimToken = nonEmpty(env["BRIM_SCHEDULER_TOKEN"]);
  if (brimOrigin !== undefined && brimToken !== undefined) {
    return { origin: brimOrigin, token: brimToken };
  }
  throw new Error(
    "Brim archive refresh credentials and service URL are required (AGENTS_API_URL/AGENTS_SCHEDULER_TOKEN or BRIM_API_URL/BRIM_SCHEDULER_TOKEN)",
  );
}

export async function refreshBrimArchive(): Promise<void> {
  const { origin, token } = resolveBrimRefreshTarget(Bun.env);
  const context = Context.current();
  const response = await fetch(new URL("/internal/v1/sync", origin), {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    // The server responds once indexing is complete. Bound the whole request
    // to the Activity's start-to-close budget instead of Bun's idle timeout.
    timeout: false,
    signal: AbortSignal.any([
      context.cancellationSignal,
      AbortSignal.timeout(context.info.startToCloseTimeoutMs),
    ]),
  });
  await response.body?.cancel();
  if (!response.ok)
    throw new Error(`Brim archive refresh returned ${String(response.status)}`);
}
