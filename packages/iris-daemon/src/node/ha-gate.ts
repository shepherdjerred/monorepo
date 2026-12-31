import type { ApprovalRisk } from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";
import type { ApprovalDescriptor } from "#src/node/permissions/action-item.ts";
import {
  extractFlagValue,
  type CliGateOutcome,
  type HostCliGate,
} from "#src/node/gates/gate-helpers.ts";

const HaDataEntitySchema = z.object({
  entity_id: z.union([z.string(), z.array(z.string())]).optional(),
});

const READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "states",
  "ls",
  "list",
  "state",
  "get",
  "services",
  "history",
  "logbook",
  "template",
  "help",
  "--help",
  "-h",
]);

/** Everyday room/comfort controls that execute immediately without an approval prompt. */
const EVERYDAY_HA_DOMAINS = new Set([
  "light",
  "climate",
  "switch",
  "fan",
  "media_player",
  "scene",
  "input_boolean",
  "input_number",
  "input_select",
  "input_text",
  "input_datetime",
  "input_button",
  "notify",
  "vacuum",
  "humidifier",
  "water_heater",
  "number",
  "select",
  "button",
  "timer",
  "counter",
  "tts",
  "todo",
  "shopping_list",
  "remote",
]);

const HIGH_RISK_HA_DOMAINS = new Set([
  "lock",
  "alarm_control_panel",
  "cover",
  "camera",
  "homeassistant",
]);

const DESTRUCTIVE_SERVICES = new Set([
  "reload",
  "restart",
  "stop",
  "shutdown",
  "delete",
  "remove",
  "reset",
  "erase",
]);

const FLAGS_WITH_VALUE = new Set([
  "--url",
  "--token",
  "--domain",
  "--search",
  "--state",
  "--entity",
  "--data",
  "--hours",
]);

const BLOCKED_SANDBOX_FLAGS = new Set(["--url", "--token"]);

function hasFlag(args: readonly string[], names: ReadonlySet<string>): boolean {
  for (const token of args) {
    if (names.has(token)) return true;
    for (const name of names) {
      if (token.startsWith(`${name}=`)) return true;
    }
  }
  return false;
}

function parseEntityIdFromJsonData(rawData: string): string | undefined {
  try {
    const parsed = HaDataEntitySchema.safeParse(JSON.parse(rawData));
    if (!parsed.success || parsed.data.entity_id === undefined) {
      return undefined;
    }
    const rawEntity = parsed.data.entity_id;
    if (typeof rawEntity === "string") {
      const trimmed = rawEntity.trim();
      return trimmed === "" ? undefined : trimmed;
    }
    const ids = rawEntity.map((id) => id.trim()).filter((id) => id !== "");
    return ids.length > 0 ? ids.join(", ") : undefined;
  } catch {
    return undefined;
  }
}

function extractEntityId(args: readonly string[]): string | undefined {
  const fromFlag = extractFlagValue(args, "--entity");
  if (fromFlag !== undefined) return fromFlag;
  const fromData = extractFlagValue(args, "--data");
  return fromData === undefined
    ? undefined
    : parseEntityIdFromJsonData(fromData);
}

function extractPositionals(args: readonly string[]): string[] {
  const positionals: string[] = [];
  let skipNext = false;
  for (const token of args) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (token === "--") continue;
    if (token.startsWith("-")) {
      if (FLAGS_WITH_VALUE.has(token)) skipNext = true;
      continue;
    }
    positionals.push(token);
  }
  return positionals;
}

/** Anything about a way in or an alarm is approved one by one. */
const ENTRANCE = /alarm|lock|security|garage|gate|door/iu;

function classifyAutomationsCommand(
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const verb = (positionals[1] ?? "list").toLowerCase();
  if (verb === "list" || verb === "ls") {
    return { decision: "allow" };
  }
  const target = positionals[2] ?? "(unspecified)";
  const risk: ApprovalRisk = DESTRUCTIVE_SERVICES.has(verb) ? "high" : "medium";
  const entityId = extractEntityId(args);
  return {
    decision: "require_approval",
    descriptor: {
      kind: "ha_call",
      scopeKey: `ha:automation:${target}`,
      scopeLabel: `The ${target} automation`,
      onceOnly: DESTRUCTIVE_SERVICES.has(verb) || ENTRANCE.test(args.join(" ")),
      risk,
      summary: `Home Assistant automation ${verb}: ${target}`,
      details: {
        subcommand: "automations",
        action: verb,
        target,
        ...(entityId === undefined ? {} : { entityId }),
        args: [...args],
      },
    },
  };
}

function parseServiceTarget(rawTarget: string): {
  readonly domain: string;
  readonly service: string;
  readonly isEveryday: boolean;
} {
  const parts = rawTarget.split(".");
  const domain = parts[0]?.trim().toLowerCase() ?? "";
  const service = parts[1]?.trim().toLowerCase() ?? "";
  const isEveryday =
    parts.length === 2 &&
    domain !== "" &&
    service !== "" &&
    EVERYDAY_HA_DOMAINS.has(domain) &&
    !DESTRUCTIVE_SERVICES.has(service);
  return { domain, service, isEveryday };
}

function resolveHaCallRisk(domain: string, service: string): ApprovalRisk {
  return HIGH_RISK_HA_DOMAINS.has(domain) || DESTRUCTIVE_SERVICES.has(service)
    ? "high"
    : "medium";
}

function scopeForService(
  domain: string,
  service: string,
  entityId: string | undefined,
  args: readonly string[],
): Pick<ApprovalDescriptor, "scopeKey" | "scopeLabel" | "onceOnly"> {
  // What a script or cover does depends on which one it is.
  const target = entityId ?? service;
  return {
    scopeKey: `ha:${domain || "unknown"}:${target}`,
    scopeLabel: `Home Assistant ${domain} ${target}`,
    onceOnly:
      domain === "" ||
      domain === "homeassistant" ||
      DESTRUCTIVE_SERVICES.has(service) ||
      ENTRANCE.test(args.join(" ")) ||
      // `--data` can name more covers, areas or devices than `--entity` shows.
      (domain === "cover" &&
        (extractFlagValue(args, "--entity") === undefined ||
          extractFlagValue(args, "--data") !== undefined)),
  };
}

function classifyCallCommand(
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const rawTarget = positionals[1] ?? "";
  const { domain, service, isEveryday } = parseServiceTarget(rawTarget);
  if (isEveryday) {
    return { decision: "allow" };
  }
  const risk = resolveHaCallRisk(domain, service);
  const entityId = extractEntityId(args);
  return {
    decision: "require_approval",
    descriptor: {
      kind: "ha_call",
      ...scopeForService(domain, service, entityId, args),
      risk,
      summary: `Call Home Assistant service ${rawTarget || "(unspecified)"}`,
      details: {
        subcommand: "call",
        domain: domain || "unknown",
        service: service || "unknown",
        target: rawTarget,
        ...(entityId === undefined ? {} : { entityId }),
        args: [...args],
      },
    },
  };
}

function classifyFireOrOtherHaCommand(
  subcommand: string,
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const entityId = extractEntityId(args);
  const entityPatch = entityId === undefined ? {} : { entityId };
  if (subcommand === "fire") {
    const eventType = positionals[1] ?? "(unspecified)";
    return {
      decision: "require_approval",
      descriptor: {
        kind: "ha_call",
        scopeKey: `ha:event:${eventType}`,
        scopeLabel: `The Home Assistant event ${eventType}`,
        onceOnly: ENTRANCE.test(args.join(" ")),
        risk: "medium",
        summary: `Fire Home Assistant event ${eventType}`,
        details: {
          subcommand: "fire",
          eventType,
          ...entityPatch,
          args: [...args],
        },
      },
    };
  }
  return {
    decision: "require_approval",
    descriptor: {
      kind: "ha_call",
      scopeKey: `ha:${subcommand}`,
      scopeLabel: `Home Assistant ${subcommand}`,
      onceOnly: true,
      risk: "medium",
      summary: `Run Home Assistant command: ${args.join(" ").slice(0, 120)}`,
      details: {
        subcommand,
        ...entityPatch,
        args: [...args],
      },
    },
  };
}

export function classifyHaCliArgs(args: readonly string[]): CliGateOutcome {
  if (hasFlag(args, BLOCKED_SANDBOX_FLAGS)) {
    return {
      decision: "deny",
      reason:
        "Blocked: --url and --token overrides are not permitted from sandboxed Iris (Home Assistant endpoint and credentials are pinned by the host broker).",
    };
  }
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    return { decision: "allow" };
  }

  const positionals = extractPositionals(args);
  const subcommand = positionals[0]?.toLowerCase() ?? "";
  if (
    subcommand === "" ||
    READ_ONLY_SUBCOMMANDS.has(subcommand) ||
    args.includes("--dry-run")
  ) {
    return { decision: "allow" };
  }
  if (subcommand === "automations" || subcommand === "automation") {
    return classifyAutomationsCommand(positionals, args);
  }
  if (subcommand === "call") {
    return classifyCallCommand(positionals, args);
  }
  return classifyFireOrOtherHaCommand(subcommand, positionals, args);
}

export const HA_GATE: HostCliGate = {
  label: "The Home Assistant action",
  autonomousError:
    "Denied: autonomous heartbeat runs cannot execute sensitive Home Assistant mutations. Ask Jerred in an interactive chat.",
  classify: (req) => classifyHaCliArgs(req.args),
};
