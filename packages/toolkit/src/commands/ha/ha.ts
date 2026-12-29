import type {
  EntityState,
  HaConfig,
  HaServiceDomain,
  HomeAssistantRestClient,
} from "@shepherdjerred/home-assistant";
import {
  createHaClient,
  describeHaError,
  resolveHaBaseUrl,
  type HaConnectionOptions,
} from "#lib/ha/client.ts";

export const HA_EXIT_CODES = {
  ok: 0,
  error: 2,
} as const;

export type HaClientLike = Pick<
  HomeAssistantRestClient,
  | "getConfig"
  | "getStates"
  | "getServices"
  | "callService"
  | "fireEvent"
  | "getHistory"
  | "getLogbook"
  | "renderTemplate"
> & {
  readonly getState: (entityId: string) => Promise<EntityState>;
};

export type HaCommandDeps = {
  readonly createClient?: (
    options: HaConnectionOptions,
  ) => Promise<HaClientLike>;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly now?: () => Date;
};

export type HaCommonOptions = HaConnectionOptions & {
  readonly json?: boolean | undefined;
};

export function emitHaOut(deps: HaCommandDeps, line: string): void {
  (deps.stdout ?? console.log)(line);
}

export function emitHaErr(deps: HaCommandDeps, line: string): void {
  (deps.stderr ?? console.error)(line);
}

function friendlyName(entity: EntityState): string {
  const raw = entity.attributes["friendly_name"];
  return typeof raw === "string" ? raw : "";
}

function entityDomain(entityId: string): string {
  const dot = entityId.indexOf(".");
  return dot === -1 ? entityId : entityId.slice(0, dot);
}

export function formatHaStateLine(entity: EntityState): string {
  const name = friendlyName(entity);
  const unit = entity.attributes["unit_of_measurement"];
  const unitSuffix = typeof unit === "string" && unit !== "" ? ` ${unit}` : "";
  const label = name === "" ? "" : `  (${name})`;
  return `${entity.entity_id.padEnd(40)} ${entity.state}${unitSuffix}${label}`;
}

export async function withHaClient<T>(
  options: HaCommonOptions,
  deps: HaCommandDeps,
  fn: (client: HaClientLike) => Promise<T>,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }> {
  const baseUrl = resolveHaBaseUrl(options);
  try {
    const client = await (deps.createClient ?? createHaClient)(options);
    const value = await fn(client);
    return { ok: true, value };
  } catch (error) {
    emitHaErr(deps, `Error: ${describeHaError(error, baseUrl)}`);
    return { ok: false };
  }
}

function summarizeDomains(
  states: readonly EntityState[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const state of states) {
    const domain = entityDomain(state.entity_id);
    counts[domain] = (counts[domain] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).toSorted((a, b) => b[1] - a[1]),
  );
}

function printStatusHuman(input: {
  readonly deps: HaCommandDeps;
  readonly baseUrl: string;
  readonly config: HaConfig;
  readonly entityCount: number;
  readonly domains: Record<string, number>;
}): void {
  const { deps, baseUrl, config, entityCount, domains } = input;
  emitHaOut(deps, `Home Assistant ${config.version} (${config.location_name})`);
  emitHaOut(deps, `URL:       ${baseUrl}`);
  emitHaOut(deps, `Time zone: ${config.time_zone}`);
  emitHaOut(
    deps,
    `Entities:  ${String(entityCount)} across ${String(Object.keys(domains).length)} domains`,
  );
  const top = Object.entries(domains)
    .slice(0, 10)
    .map(([domain, count]) => `${domain}=${String(count)}`)
    .join(", ");
  if (top.length > 0) {
    emitHaOut(deps, `Top:       ${top}`);
  }
}

export async function haStatusCommand(
  options: HaCommonOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  const baseUrl = resolveHaBaseUrl(options);
  const res = await withHaClient(options, deps, async (client) => {
    const [config, states] = await Promise.all([
      client.getConfig(),
      client.getStates(),
    ]);
    return { config, states };
  });
  if (!res.ok) return HA_EXIT_CODES.error;

  const domains = summarizeDomains(res.value.states);
  if (options.json === true) {
    emitHaOut(
      deps,
      JSON.stringify(
        {
          url: baseUrl,
          version: res.value.config.version,
          locationName: res.value.config.location_name,
          timeZone: res.value.config.time_zone,
          unitSystem: res.value.config.unit_system,
          entityCount: res.value.states.length,
          domains,
        },
        null,
        2,
      ),
    );
    return HA_EXIT_CODES.ok;
  }

  printStatusHuman({
    deps,
    baseUrl,
    config: res.value.config,
    entityCount: res.value.states.length,
    domains,
  });
  return HA_EXIT_CODES.ok;
}

export type HaStatesOptions = HaCommonOptions & {
  readonly domain?: string | undefined;
  readonly search?: string | undefined;
  readonly stateFilter?: string | undefined;
};

export async function haStatesCommand(
  options: HaStatesOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  const res = await withHaClient(options, deps, (client) => client.getStates());
  if (!res.ok) return HA_EXIT_CODES.error;

  const domainNeedle = options.domain?.trim().toLowerCase();
  const searchNeedle = options.search?.trim().toLowerCase();
  const stateNeedle = options.stateFilter?.trim().toLowerCase();

  const filtered = res.value
    .filter((item) => {
      if (
        domainNeedle !== undefined &&
        domainNeedle !== "" &&
        entityDomain(item.entity_id).toLowerCase() !== domainNeedle
      ) {
        return false;
      }
      if (
        stateNeedle !== undefined &&
        stateNeedle !== "" &&
        item.state.toLowerCase() !== stateNeedle
      ) {
        return false;
      }
      if (searchNeedle !== undefined && searchNeedle !== "") {
        const hay = `${item.entity_id} ${friendlyName(item)}`.toLowerCase();
        if (!hay.includes(searchNeedle)) return false;
      }
      return true;
    })
    .toSorted((a, b) => a.entity_id.localeCompare(b.entity_id));

  if (options.json === true) {
    emitHaOut(deps, JSON.stringify(filtered, null, 2));
    return HA_EXIT_CODES.ok;
  }

  if (filtered.length === 0) {
    emitHaOut(deps, "No matching entities.");
    return HA_EXIT_CODES.ok;
  }
  for (const item of filtered) {
    emitHaOut(deps, formatHaStateLine(item));
  }
  return HA_EXIT_CODES.ok;
}

export async function haStateCommand(
  entityId: string | undefined,
  options: HaCommonOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  if (entityId === undefined || !entityId.includes(".")) {
    emitHaErr(
      deps,
      "Error: expected <domain.entity> (e.g. `toolkit ha state light.office`).",
    );
    return HA_EXIT_CODES.error;
  }

  const res = await withHaClient(options, deps, (client) =>
    client.getState(entityId),
  );
  if (!res.ok) return HA_EXIT_CODES.error;

  if (options.json === true) {
    emitHaOut(deps, JSON.stringify(res.value, null, 2));
    return HA_EXIT_CODES.ok;
  }

  emitHaOut(deps, formatHaStateLine(res.value));
  if (res.value.last_changed !== undefined) {
    emitHaOut(deps, `Last changed: ${res.value.last_changed}`);
  }
  emitHaOut(
    deps,
    `Attributes:   ${JSON.stringify(res.value.attributes, null, 2)}`,
  );
  return HA_EXIT_CODES.ok;
}

export type HaServicesOptions = HaCommonOptions & {
  readonly domain?: string | undefined;
};

function formatServicesHuman(
  deps: HaCommandDeps,
  domains: readonly HaServiceDomain[],
): void {
  for (const entry of domains) {
    const names = Object.keys(entry.services).toSorted();
    emitHaOut(deps, `${entry.domain} (${String(names.length)}):`);
    for (const svc of names) {
      const desc = entry.services[svc]?.description?.trim();
      const suffix =
        desc !== undefined && desc !== "" ? ` — ${desc.slice(0, 90)}` : "";
      emitHaOut(deps, `  ${entry.domain}.${svc}${suffix}`);
    }
  }
}

export async function haServicesCommand(
  options: HaServicesOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  const res = await withHaClient(options, deps, (client) =>
    client.getServices(),
  );
  if (!res.ok) return HA_EXIT_CODES.error;

  const domainNeedle = options.domain?.trim().toLowerCase();
  const filtered = res.value
    .filter((entry) =>
      domainNeedle === undefined || domainNeedle === ""
        ? true
        : entry.domain.toLowerCase() === domainNeedle,
    )
    .toSorted((a, b) => a.domain.localeCompare(b.domain));

  if (options.json === true) {
    emitHaOut(deps, JSON.stringify(filtered, null, 2));
    return HA_EXIT_CODES.ok;
  }

  if (filtered.length === 0) {
    emitHaOut(deps, "No matching services.");
    return HA_EXIT_CODES.ok;
  }
  formatServicesHuman(deps, filtered);
  return HA_EXIT_CODES.ok;
}
