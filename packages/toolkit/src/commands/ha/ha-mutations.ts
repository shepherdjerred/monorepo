import type { ServiceCallResult } from "@shepherdjerred/home-assistant";
import {
  HA_EXIT_CODES,
  emitHaErr,
  emitHaOut,
  formatHaStateLine,
  haStatesCommand,
  withHaClient,
  type HaCommandDeps,
  type HaCommonOptions,
} from "#commands/ha/ha.ts";

export type HaCallOptions = HaCommonOptions & {
  readonly entities?: readonly string[] | undefined;
  readonly dataJson?: string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly returnResponse?: boolean | undefined;
};

export type HaFireOptions = HaCommonOptions & {
  readonly dataJson?: string | undefined;
  readonly dryRun?: boolean | undefined;
};

function parseJsonObject(
  raw: string | undefined,
):
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  if (raw === undefined || raw.trim() === "") {
    return { ok: true, data: {} };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {
        ok: false,
        error: "--data must be a JSON object (e.g. '{\"brightness_pct\":50}')",
      };
    }
    return { ok: true, data: Object.fromEntries(Object.entries(parsed)) };
  } catch (error) {
    return {
      ok: false,
      error: `invalid JSON in --data: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function parseServiceTarget(
  target: string | undefined,
): { readonly domain: string; readonly service: string } | null {
  const parts = target?.split(".") ?? [];
  const domain = parts[0]?.trim() ?? "";
  const service = parts[1]?.trim() ?? "";
  if (domain === "" || service === "" || parts.length !== 2) return null;
  return { domain, service };
}

function mergeEntitiesIntoPayload(
  base: Record<string, unknown>,
  entities: readonly string[] | undefined,
): Record<string, unknown> {
  const list = entities ?? [];
  if (list.length === 0 || base["entity_id"] !== undefined) return base;
  return {
    ...base,
    entity_id: list.length === 1 ? list[0] : [...list],
  };
}

function printCallResult(
  deps: HaCommandDeps,
  target: { readonly domain: string; readonly service: string },
  result: ServiceCallResult,
  asJson: boolean,
): void {
  if (asJson) {
    emitHaOut(deps, JSON.stringify(result, null, 2));
    return;
  }
  if (Array.isArray(result)) {
    emitHaOut(
      deps,
      `Called ${target.domain}.${target.service} (${String(result.length)} state change(s))`,
    );
    for (const changed of result) {
      emitHaOut(deps, `  ${formatHaStateLine(changed)}`);
    }
    return;
  }
  emitHaOut(deps, `Called ${target.domain}.${target.service}`);
  emitHaOut(deps, JSON.stringify(result, null, 2));
}

export async function haCallCommand(
  rawTarget: string | undefined,
  options: HaCallOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  const target = parseServiceTarget(rawTarget);
  if (target === null) {
    emitHaErr(
      deps,
      "Error: expected <domain.service> (e.g. `toolkit ha call light.turn_on --entity light.office`).",
    );
    return HA_EXIT_CODES.error;
  }

  const parsedData = parseJsonObject(options.dataJson);
  if (!parsedData.ok) {
    emitHaErr(deps, `Error: ${parsedData.error}`);
    return HA_EXIT_CODES.error;
  }
  const payload = mergeEntitiesIntoPayload(parsedData.data, options.entities);

  if (options.dryRun === true) {
    const preview = {
      dryRun: true,
      domain: target.domain,
      service: target.service,
      data: payload,
      returnResponse: options.returnResponse === true,
    };
    emitHaOut(
      deps,
      options.json === true
        ? JSON.stringify(preview, null, 2)
        : `[dry-run] POST /api/services/${target.domain}/${target.service} ${JSON.stringify(payload)}`,
    );
    return HA_EXIT_CODES.ok;
  }

  const callOpts =
    options.returnResponse === true ? { returnResponse: true } : {};
  const res = await withHaClient(options, deps, (client) =>
    client.callService(target.domain, target.service, payload, callOpts),
  );
  if (!res.ok) return HA_EXIT_CODES.error;

  printCallResult(deps, target, res.value, options.json === true);
  return HA_EXIT_CODES.ok;
}

export async function haFireCommand(
  eventType: string | undefined,
  options: HaFireOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  const cleanEvent = eventType?.trim() ?? "";
  if (cleanEvent === "") {
    emitHaErr(
      deps,
      "Error: expected <event_type> (e.g. `toolkit ha fire my_custom_event`).",
    );
    return HA_EXIT_CODES.error;
  }
  const parsedData = parseJsonObject(options.dataJson);
  if (!parsedData.ok) {
    emitHaErr(deps, `Error: ${parsedData.error}`);
    return HA_EXIT_CODES.error;
  }

  if (options.dryRun === true) {
    const preview = {
      dryRun: true,
      eventType: cleanEvent,
      data: parsedData.data,
    };
    emitHaOut(
      deps,
      options.json === true
        ? JSON.stringify(preview, null, 2)
        : `[dry-run] POST /api/events/${cleanEvent} ${JSON.stringify(parsedData.data)}`,
    );
    return HA_EXIT_CODES.ok;
  }

  const res = await withHaClient(options, deps, (client) =>
    client.fireEvent(cleanEvent, parsedData.data),
  );
  if (!res.ok) return HA_EXIT_CODES.error;

  emitHaOut(
    deps,
    options.json === true
      ? JSON.stringify(res.value, null, 2)
      : res.value.message,
  );
  return HA_EXIT_CODES.ok;
}

export async function haAutomationsCommand(
  action: string | undefined,
  entityId: string | undefined,
  options: HaCallOptions,
  deps: HaCommandDeps = {},
): Promise<number> {
  const verb = (action ?? "list").toLowerCase();
  if (verb === "list" || verb === "ls") {
    return haStatesCommand({ ...options, domain: "automation" }, deps);
  }
  const serviceByVerb: Record<string, string> = {
    trigger: "trigger",
    enable: "turn_on",
    disable: "turn_off",
  };
  const service = serviceByVerb[verb];
  if (service === undefined) {
    emitHaErr(
      deps,
      `Error: unknown automations action '${verb}' (expected list, trigger, enable, or disable).`,
    );
    return HA_EXIT_CODES.error;
  }
  if (entityId === undefined || !entityId.startsWith("automation.")) {
    emitHaErr(
      deps,
      `Error: expected an automation entity id (e.g. automation.morning_routine) for '${verb}'.`,
    );
    return HA_EXIT_CODES.error;
  }
  return haCallCommand(
    `automation.${service}`,
    { ...options, entities: [entityId] },
    deps,
  );
}
