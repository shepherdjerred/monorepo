import type { ActorInput } from "@shepherdjerred/security/contract";
import { enrichActorWithHerdr } from "#lib/agent/stamp.ts";
import { hubBaseUrl } from "#lib/incidents/client.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import { sessionActor } from "#lib/tracker/context.ts";
import { securityActor, securityApi, type SecurityApi } from "./client.ts";

export type SecurityRuntimeOptions = {
  readonly url?: string | undefined;
  readonly actorKey?: string | undefined;
  readonly actorKind?: string | undefined;
  readonly actorName?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
};

export type SecurityRuntime = {
  readonly url: string;
  readonly api: SecurityApi;
  readonly actor: () => Promise<ActorInput>;
};

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Resolve Hub's base URL for `toolkit security`:
 * `--url` > `HUB_URL` > `OPS_DASHBOARD_URL` / `~/.toolkit/config.toml` > default Hub URL.
 */
export async function resolveSecurityBaseUrl(
  options: Pick<SecurityRuntimeOptions, "url" | "env"> = {},
): Promise<string> {
  const env = options.env ?? Bun.env;
  const explicit = nonEmpty(options.url) ?? nonEmpty(env["HUB_URL"]);
  if (explicit !== undefined) return hubBaseUrl(explicit);
  const config = await loadToolkitConfig({ environment: env });
  return hubBaseUrl(await config.value("opsDashboardUrl"));
}

export async function buildSecurityRuntime(
  options: SecurityRuntimeOptions = {},
): Promise<SecurityRuntime> {
  const env = options.env ?? Bun.env;
  const config = await loadToolkitConfig({ environment: env });
  const explicit = nonEmpty(options.url) ?? nonEmpty(env["HUB_URL"]);
  const url = hubBaseUrl(explicit ?? (await config.value("opsDashboardUrl")));
  return {
    url,
    api: securityApi(url),
    actor: async () =>
      securityActor(
        await enrichActorWithHerdr(
          await sessionActor(
            {
              "actor-key": options.actorKey,
              "actor-kind": options.actorKind,
              "actor-name": options.actorName,
            },
            config,
            env,
          ),
          env,
        ),
      ),
  };
}
