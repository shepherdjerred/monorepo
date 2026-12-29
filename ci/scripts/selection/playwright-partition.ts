import type { PlaywrightSelection } from "./playwright-targets.ts";

const MEDIA_PACKAGES = new Set([
  "@shepherdjerred/media",
  "@shepherdjerred/tasknotes-web",
  "@shepherdjerred/delivery",
]);
const APPS_PAIR = ["@shepherdjerred/artifacts", "@shepherdjerred/tracker"];
const APPS_PACKAGES = new Set([...APPS_PAIR, "@shepherdjerred/console-audit"]);

export type PlaywrightPartition = "all" | "primary" | "apps" | "media";

export function parsePlaywrightPartition(
  args: readonly string[],
): PlaywrightPartition {
  if (args.length === 0) return "all";
  const [option, partition] = args;
  if (
    option === "--partition" &&
    args.length === 2 &&
    (partition === "primary" || partition === "apps" || partition === "media")
  ) {
    return partition;
  }
  throw new Error("Usage: run-playwright.ts [--partition primary|apps|media]");
}

function matchesPartition(
  packageName: string,
  partition: Exclude<PlaywrightPartition, "all">,
): boolean {
  if (partition === "media") return MEDIA_PACKAGES.has(packageName);
  if (partition === "apps") return APPS_PACKAGES.has(packageName);
  return !MEDIA_PACKAGES.has(packageName) && !APPS_PACKAGES.has(packageName);
}

export function partitionPlaywrightSelection(
  selection: PlaywrightSelection,
  partition: PlaywrightPartition,
): PlaywrightSelection {
  if (partition === "all") return selection;
  const targets = selection.targets.filter((target) =>
    matchesPartition(target.package, partition),
  );
  return {
    ...selection,
    targets,
    reasons: Object.fromEntries(
      targets.map((target) => [
        target.package,
        selection.reasons[target.package] ?? [],
      ]),
    ),
  };
}

export function browserTaskConcurrency(
  partition: PlaywrightPartition,
  packages: readonly string[],
): 1 | 2 {
  // These suites use separate servers, ports and reports. Delivery can run
  // two harnesses within one task, so cap even the full set at two slots.
  if (partition === "media") {
    return packages.length >= 2 &&
      new Set(packages).size === packages.length &&
      packages.every((name) => MEDIA_PACKAGES.has(name))
      ? 2
      : 1;
  }
  // Tracker and Artifacts can still share two slots with the console audit.
  // Its servers and reports are separate from both app suites.
  return partition === "apps" &&
    new Set(packages).size === packages.length &&
    packages.every((name) => APPS_PACKAGES.has(name)) &&
    APPS_PAIR.every((name) => packages.includes(name))
    ? 2
    : 1;
}
