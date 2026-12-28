import type { PlaywrightSelection } from "./playwright-targets.ts";

const MEDIA_PACKAGES = new Set([
  "@shepherdjerred/media",
  "@shepherdjerred/tasknotes-web",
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

// Keep two slots for Tracker and Artifacts when the console audit joins
// them. Its servers use their own ports and fixtures, and each package
// writes a separate report. Other partitions can start multi-worker suites.
export function browserTaskConcurrency(
  partition: PlaywrightPartition,
  packages: readonly string[],
): 1 | 2 {
  return partition === "apps" &&
    new Set(packages).size === packages.length &&
    packages.every((name) => APPS_PACKAGES.has(name)) &&
    APPS_PAIR.every((name) => packages.includes(name))
    ? 2
    : 1;
}
