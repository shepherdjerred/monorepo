#!/usr/bin/env bun

/**
 * Config-level suppressions — every relaxation of the shared oxlint preset in
 * a tracked `oxlint.config.ts`, the preset's own, and every relaxation in the
 * other tools' configs (`tools.ts`: hadolint, ruff, pyright, markdownlint,
 * golangci-lint, SwiftLint, PHPStan, .NET, PMD, Cargo, oxfmt, jscpd, knip, gitleaks,
 * Trivy, ShellCheck, lint-script flags, compliance and language-coverage
 * exemptions), recorded as `entry -> reason` under `config-suppressions` in
 * `.quality-baseline.json`.
 *
 * The check computes the entries and requires them to equal the recorded
 * ones exactly (`judge.ts`); an entry filed as `legacy: unreviewed` must
 * predate the change (`merge-base.ts`). How many are unreviewed is printed,
 * counted from the entries, and never stored. `--update` rewrites the section: it
 * keeps reasons, drops vanished entries and gives new ones a `TODO` reason
 * that still fails (or `stated in the config` where the config states one).
 */

import path from "node:path";
import {
  defaultIgnorePatterns,
  recommended,
} from "@shepherdjerred/oxlint-config";
import { z } from "zod";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import {
  BASELINE_FILE,
  byCodePoint,
  judgeSnapshot,
  parseSection,
  unreviewedCount,
  updateSection,
  writeSection,
  type Snapshot,
} from "./judge.ts";
import { legacyFailuresSinceBase } from "./merge-base.ts";
import {
  configEntries,
  OxlintConfigSchema,
  presetEntries,
  type Preset,
} from "./oxlint-entries.ts";
import { collectToolSnapshot, type ToolSnapshot } from "./tools.ts";

/** The snapshot key for the preset's own relaxations. */
export const PRESET_KEY = "packages/oxlint-config/src/index.ts";

const CONFIG_PATTERN = /(?:^|\/)oxlint\.config\.ts$/u;

/** One preset per `recommended()` option that changes its overrides. */
export function presetVariants(): Preset[] {
  const presets: Preset[] = [];
  for (const react of [false, true]) {
    for (const accessibility of [false, true]) {
      presets.push({
        name: `react=${String(react)} accessibility=${String(accessibility)}`,
        config: OxlintConfigSchema.parse(recommended({ react, accessibility })),
      });
    }
  }
  return presets;
}

const ModuleSchema = z.looseObject({ default: z.unknown() });

/** The snapshot of every tracked oxlint config under `root`. */
export async function collectSnapshot(root: string): Promise<Snapshot> {
  const tracked = await trackedExistingFiles([
    "oxlint.config.ts",
    "*/oxlint.config.ts",
  ]);
  const configs = tracked
    .filter((file) => CONFIG_PATTERN.test(file))
    .sort(byCodePoint);
  const presets = presetVariants();
  const snapshot = new Map<string, string[]>();
  for (const config of configs) {
    const imported: unknown = await import(path.resolve(root, config));
    const entries = configEntries(
      config,
      ModuleSchema.parse(imported).default,
      presets,
      defaultIgnorePatterns,
    );
    if (entries.length > 0) snapshot.set(config, entries);
  }
  snapshot.set(
    PRESET_KEY,
    presetEntries(
      OxlintConfigSchema.parse(
        recommended({ react: true, accessibility: true }),
      ),
      defaultIgnorePatterns,
    ),
  );
  return snapshot;
}

function countByKind(snapshot: Snapshot): string {
  const kinds = new Map<string, number>();
  for (const [config, entries] of snapshot) {
    if (config === PRESET_KEY) continue;
    for (const entry of entries) {
      const kind = entry.split(" ", 1)[0] ?? entry;
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    }
  }
  return [...kinds]
    .sort(([a], [b]) => byCodePoint(a, b))
    .map(([kind, count]) => `${kind} ${String(count)}`)
    .join(", ");
}

function countByFamily(tools: ToolSnapshot): string {
  const families = new Map<string, number>();
  for (const [config, entries] of tools.snapshot) {
    const family = tools.families.get(config) ?? "?";
    families.set(family, (families.get(family) ?? 0) + entries.length);
  }
  return [...families]
    .sort(([a], [b]) => byCodePoint(a, b))
    .map(([family, count]) => `${family} ${String(count)}`)
    .join(", ");
}

async function main(): Promise<void> {
  const root = process.cwd();
  const text = await Bun.file(BASELINE_FILE).text();
  const recorded = parseSection(text);
  const oxlint = await collectSnapshot(root);
  const tools = await collectToolSnapshot();
  const snapshot: Snapshot = new Map([...oxlint, ...tools.snapshot]);
  if (process.argv.includes("--update")) {
    const updated = updateSection(snapshot, recorded, tools.stated);
    await Bun.write(BASELINE_FILE, writeSection(text, updated));
    console.log(
      `config-suppressions: rewrote ${BASELINE_FILE}; new entries carry a TODO reason that still fails until replaced`,
    );
    return;
  }
  const packageEntries = [...oxlint]
    .filter(([config]) => config !== PRESET_KEY)
    .flatMap(([, entries]) => entries);
  const toolEntries = [...tools.snapshot.values()].flat();
  console.log(
    `config-suppressions: oxlint ${String(packageEntries.length)} entries in ${String(oxlint.size - 1)} configs (${countByKind(oxlint)}), ${String(oxlint.get(PRESET_KEY)?.length ?? 0)} in the preset`,
  );
  console.log(
    `config-suppressions: tools ${String(toolEntries.length)} entries in ${String(tools.snapshot.size)} configs (${countByFamily(tools)}); ${String(unreviewedCount(recorded))} unreviewed overall`,
  );
  const failures = [
    ...judgeSnapshot(snapshot, recorded, tools.stated),
    ...(await legacyFailuresSinceBase(root, recorded)),
  ];
  for (const failure of failures) console.error(`FAIL: ${failure}`);
  if (failures.length > 0) {
    console.error(
      `\nConfig-suppression check failed. Remove the relaxation, or record it with a one-line reason; \`bun run check-config-suppressions -- --update\` syncs ${BASELINE_FILE} and leaves new entries to be reasoned.`,
    );
    process.exit(1);
  }
  console.log("config-suppressions: passed");
}

if (import.meta.main) {
  await main();
}
