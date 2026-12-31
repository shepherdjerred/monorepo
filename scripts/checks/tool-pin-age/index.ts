#!/usr/bin/env bun

/**
 * Every tool pinned across `.mise.toml`, `mise.lock` rebuilds, root
 * `package.json` `devDependencies`, the dotfiles mise configs,
 * `dotnet-tools.json`, Storm Gradle Java linters, the Storm Forum PHP image,
 * and unmanaged `version-catalog` entries was at least 30 days old when
 * adopted, or is recorded as a targeted update. Managed `version-catalog`
 * entries are verified against Renovate's fail-closed 30-day policy.
 *
 *   bun run check-tool-pin-age           # offline check
 *   bun run check-tool-pin-age --update  # look up and record changed pins
 *   bun run check-tool-pin-age --update --targeted jq  # jq may be any age
 */

import path from "node:path";
import { parseArgs } from "node:util";

import { run } from "../../lib/run.ts";
import { resolveChangeBase, textAt } from "../../tools/change-scope.ts";
import {
  ageViolations,
  parseExtraPins,
  parsePins,
  parseRecords,
  PINS_FILE,
  RECORDS_FILE,
  startingListGrowth,
} from "./judge.ts";
import { catalogRenovateViolations } from "./renovate-policy.ts";
import {
  lookupPinRelease,
  releaseFrom,
  updateRecords,
  type Release,
} from "./update.ts";

const { values: options } = parseArgs({
  options: {
    update: { type: "boolean", default: false },
    targeted: { type: "string", multiple: true, default: [] },
  },
});
if (options.targeted.length > 0 && !options.update) {
  throw new Error("--targeted records a pin, so it needs --update");
}

const root = path.resolve(import.meta.dir, "../../..");
const read = (relPath: string): Promise<string> =>
  Bun.file(path.join(root, relPath)).text();
const recordsFile = Bun.file(path.join(root, RECORDS_FILE));

async function miseLookup(
  tool: string,
  version: string,
): Promise<Release | undefined> {
  const { stdout } = await run(["mise", "ls-remote", tool, "--json"], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  return releaseFrom(stdout, tool, version);
}

const [
  miseText,
  miseLockText,
  packageJson,
  dotfilesMiseText,
  dotfilesWindowsMiseText,
  dotnetToolsJson,
  gradleCatalogText,
  stormForumDockerfile,
  ciImageDockerfile,
  versionCatalogJson,
  renovateJson,
] = await Promise.all([
  read(PINS_FILE),
  read("mise.lock"),
  read("package.json"),
  read("packages/dotfiles/private_dot_config/mise/config.toml"),
  read("packages/dotfiles-windows/private_dot_config/mise/config.toml"),
  read("packages/tasknotes-windows/.config/dotnet-tools.json"),
  read("packages/the-storm/plugin/gradle/libs.versions.toml"),
  read("packages/storm-forum/Dockerfile"),
  read("ci/ci-image/Dockerfile"),
  read("packages/version-catalog/src/catalog.json"),
  read("renovate.json"),
]);

const pins = {
  ...parsePins(Bun.TOML.parse(miseText)),
  ...parseExtraPins({
    packageJson,
    dotfilesMise: Bun.TOML.parse(dotfilesMiseText),
    dotfilesWindowsMise: Bun.TOML.parse(dotfilesWindowsMiseText),
    dotnetToolsJson,
    gradleCatalog: Bun.TOML.parse(gradleCatalogText),
    stormForumDockerfile,
    ciImageDockerfile,
    miseLock: Bun.TOML.parse(miseLockText),
    versionCatalogJson,
  }),
};
const recorded = parseRecords(await recordsFile.text());

if (options.update) {
  const { records, unknown } = await updateRecords(
    pins,
    recorded,
    { now: new Date(), targeted: new Set(options.targeted) },
    (tool, version) => lookupPinRelease(tool, version, miseLookup),
  );
  await recordsFile.write(`${JSON.stringify({ tools: records }, null, 2)}\n`);
  for (const pin of unknown) {
    console.error(
      `${pin}: upstream metadata has no release date; record it in ${RECORDS_FILE} by hand, with the release page as its source`,
    );
  }
}

const records = parseRecords(await recordsFile.text());
const base = await resolveChangeBase("check-tool-pin-age", root, Bun.env);
const baseText = await textAt(root, base, RECORDS_FILE);
const violations = [
  ...ageViolations(pins, records, new Date()),
  ...startingListGrowth(
    records,
    baseText === undefined ? undefined : parseRecords(baseText),
  ),
  ...catalogRenovateViolations(versionCatalogJson, renovateJson),
];
if (violations.length > 0) {
  console.error(`Tool pins that break the 30-day rule (${RECORDS_FILE}):\n`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
const young = Object.values(records).filter(
  ({ exception }) => exception !== undefined,
).length;
console.log(
  `${String(Object.keys(pins).length)} tool pins have a release date; ${String(young)} adopted early under a recorded exception; managed version-catalog entries gated by Renovate 30-day policy.`,
);
