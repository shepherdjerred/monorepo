import { OTLP_GATEWAY_BASE_URL } from "@shepherdjerred/homelab/cdk8s/src/misc/otlp.ts";
import type { Fleet, FleetContainer } from "./fleet.ts";
import { TRACE_ENTRY_POINTS } from "./trace-entry-points.ts";

/**
 * Containers of a first-party image that run only third-party software, which
 * this repository does not instrument, each with what it runs. Not debt: an
 * entry leaves when its container does.
 */
export const THIRD_PARTY_CONTAINERS: ReadonlyMap<string, string> = new Map([
  ["arcade/arcade-edge/caddy", "Caddy"],
  ["buildkitd/buildkitd/buildkitd", "BuildKit"],
  [
    "media/media-maintainerr/authenticated-gateway",
    "Caddy in front of the Maintainerr UI and API",
  ],
  [
    "prometheus/nvme-metrics-collector/nvme-metrics-collector",
    "nvme-cli shell textfile collector",
  ],
  [
    "prometheus/smartctl-collector/smartctl-collector",
    "smartmontools shell textfile collector",
  ],
  [
    "prometheus/zfs-snapshots-collector/zfs-snapshots-collector",
    "zfsutils-linux shell textfile collector",
  ],
  [
    "prometheus/zfs-zpool-collector/zfs-zpool-collector",
    "zfsutils-linux shell textfile collector",
  ],
  ["redlib/redlib/main", "Redlib"],
  ["s3-static-sites/s3-static-sites/caddy", "Caddy"],
  ["s3-static-sites/s3-static-sites-private/caddy", "Caddy"],
  [
    "temporal/temporal-temporal-server/authenticated-external-gateway",
    "Caddy in front of the Temporal server",
  ],
  [
    "temporal/temporal-temporal-ui/authenticated-gateway",
    "Caddy in front of the Temporal UI",
  ],
]);

/** Every image this repository builds is one its own Delivery release selects. */
const FIRST_PARTY_IMAGE = /Delivery requires image\b(?::([a-z0-9-]+))?/u;

/** The script a command names, such as `src/server/index.ts`. */
const SCRIPT = /\S+\.(?:ts|js)\b/u;

function firstPartyContainers(fleet: Fleet): FleetContainer[] {
  return fleet.workloads
    .flatMap((workload) => workload.containers)
    .filter(
      (container) =>
        !container.runsToCompletion &&
        FIRST_PARTY_IMAGE.test(container.spec.image ?? ""),
    );
}

/** Whether it is given the collector and tracing is not switched off. */
function exportsTraces({ spec }: FleetContainer): boolean {
  const env = spec.env ?? [];
  return (
    env.some(
      ({ name, value }) =>
        name === "OTEL_EXPORTER_OTLP_ENDPOINT" &&
        value === OTLP_GATEWAY_BASE_URL,
    ) &&
    !env.some(
      ({ name, value }) =>
        name === "TELEMETRY_ENABLED" && value?.trim().toLowerCase() === "false",
    )
  );
}

const ENTRY_POINTS_FILE =
  "packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts";

/** What a container runs, as `TRACE_ENTRY_POINTS` names it. */
function entryPointOf({ spec }: FleetContainer): string {
  // Only Delivery's own chart asks for its image without naming it.
  const image = FIRST_PARTY_IMAGE.exec(spec.image ?? "")?.[1] ?? "delivery";
  const command = [...(spec.command ?? []), ...(spec.args ?? [])].join(" ");
  if (command === "") return image;
  return `${image} ${SCRIPT.exec(command)?.[0] ?? command}`;
}

/** Names the missing line, with the path most packages would have. */
function missingEntry(container: FleetContainer): string {
  const entry = entryPointOf(container);
  const [image = "", script = ""] = entry.split(" ", 2);
  const source = SCRIPT.test(script) ? script : "src/index.ts";
  const line = `["${entry}", "packages/${image}/${source}"],`;
  return `${container.key} runs ${entry}, which has no entry point: add ${line} to ${ENTRY_POINTS_FILE}, with the path of the file it starts if that differs`;
}

/**
 * Long-running containers of an image this repository builds that are not
 * told to send their traces to the collector
 * (`<namespace>/<workload>/<container>`). Whether the network lets the rest
 * reach it is `blockedConfiguredConnections`'s question, and whether their
 * code starts tracing is `TRACE_ENTRY_POINTS`'s.
 */
export function containersWithoutTraceExport(fleet: Fleet): string[] {
  return firstPartyContainers(fleet)
    .filter((container) => !exportsTraces(container))
    .map(({ key }) => key);
}

/**
 * Containers told to send traces whose entry point `entryPoints` does not
 * name, so nothing checks that their code traces at all, and entries that no
 * container uses.
 */
export function traceEntryPointMismatches(
  fleet: Fleet,
  entryPoints: ReadonlyMap<string, string> = TRACE_ENTRY_POINTS,
): string[] {
  const exporting = firstPartyContainers(fleet).filter((container) =>
    exportsTraces(container),
  );
  const used = new Set(exporting.map((container) => entryPointOf(container)));
  return [
    ...exporting
      .filter((container) => !entryPoints.has(entryPointOf(container)))
      .map((container) => missingEntry(container)),
    ...[...entryPoints.keys()]
      .filter((entry) => !used.has(entry))
      .map(
        (entry) =>
          `no container runs ${entry}: delete it from ${ENTRY_POINTS_FILE}`,
      ),
  ];
}
