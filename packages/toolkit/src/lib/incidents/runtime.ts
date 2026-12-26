import path from "node:path";
import type { ActorInput } from "@shepherdjerred/incidents/contract";
import {
  loadToolkitConfig,
  TOOLKIT_CONFIG_DEFINITION,
} from "#lib/toolkit-config.ts";
import { sessionActor } from "#lib/tracker/context.ts";
import {
  resolveAutoProvider,
  type AutoProviderChoice,
} from "./auto-provider.ts";
import { createRecommendProviderClient } from "./recommend-provider-client.ts";
import {
  hubBaseUrl,
  incidentActor,
  incidentsApi,
  type IncidentsApi,
} from "./client.ts";
import {
  fileDispatchHandles,
  type DispatchHandles,
} from "./dispatch-handles.ts";
import { realScheduler, type Scheduler } from "./scheduler.ts";
import {
  processSpawner,
  repoLocation,
  type RepoLocation,
  type Spawner,
} from "./spawn.ts";
import { incidentStream, type IncidentStream } from "./stream.ts";

export type IncidentRuntimeOptions = {
  readonly hubUrl?: string | undefined;
  readonly actorKey?: string | undefined;
  readonly actorKind?: string | undefined;
  readonly actorName?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly log?: ((line: string) => void) | undefined;
};

export type IncidentRuntime = {
  readonly url: string;
  readonly api: IncidentsApi;
  readonly actor: () => Promise<ActorInput>;
  readonly stream: IncidentStream;
  readonly scheduler: Scheduler;
  readonly spawner: Spawner;
  readonly spawnerName: string;
  readonly spawnMachine?: string | null | undefined;
  readonly repo: () => RepoLocation;
  readonly handles: DispatchHandles;
  readonly hubUrl: string | null;
  readonly resolveAutoProvider: () => Promise<AutoProviderChoice>;
  readonly log: (line: string) => void;
  readonly signal?: AbortSignal | undefined;
};

export async function buildIncidentRuntime(
  options: IncidentRuntimeOptions = {},
): Promise<IncidentRuntime> {
  const config = await loadToolkitConfig();
  const url = hubBaseUrl(
    options.hubUrl ?? (await config.value("opsDashboardUrl")),
  );
  const spawner = await config.value("incidentSpawner");
  const spawnMachine = await config.value("incidentSpawnMachine");
  return {
    url,
    api: incidentsApi(url),
    actor: async () =>
      incidentActor(
        await sessionActor(
          {
            "actor-key": options.actorKey,
            "actor-kind": options.actorKind,
            "actor-name": options.actorName,
          },
          config,
        ),
      ),
    stream: incidentStream(url),
    scheduler: realScheduler,
    spawner: processSpawner(spawner),
    spawnerName: path.basename(spawner),
    spawnMachine: spawnMachine === "" ? null : spawnMachine,
    repo: () => repoLocation(),
    handles: fileDispatchHandles(),
    hubUrl:
      url === hubBaseUrl(TOOLKIT_CONFIG_DEFINITION.opsDashboardUrl.default)
        ? null
        : url,
    log:
      options.log ??
      ((line) => {
        console.error(line);
      }),
    resolveAutoProvider: async () => {
      const envUrl = Bun.env["AGENTS_API_URL"]?.trim();
      const agentsToken = Bun.env["AGENTS_DEVICE_TOKEN"]?.trim();
      const brimToken = Bun.env["BRIM_DEVICE_TOKEN"]?.trim();
      const baseUrl =
        envUrl === undefined || envUrl.length === 0
          ? await config.value("agentsApiUrl")
          : envUrl;
      const token =
        agentsToken !== undefined && agentsToken.length > 0
          ? agentsToken
          : brimToken !== undefined && brimToken.length > 0
            ? brimToken
            : undefined;
      return resolveAutoProvider(() =>
        createRecommendProviderClient({ baseUrl, token }),
      );
    },
    signal: options.signal,
  };
}
