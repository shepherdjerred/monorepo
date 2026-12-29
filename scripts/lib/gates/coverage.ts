import { z } from "zod";
import {
  parseUncoveredTests,
  UNCOVERED_FILE,
} from "../../checks/script-coverage/lists.ts";
import { addedScriptImports, expandedWorkspaces, gitText } from "./git.ts";

const scriptTest = /^(?:ci\/)?scripts\/.+\.(?:spec|test)\.tsx?$/u;
const dependencies = z.record(z.string(), z.string()).optional();
const scriptManifest = z.object({
  dependencies,
  devDependencies: dependencies,
});

// Covered tests can start loading new code even when no script changes.
async function expandsDependency(
  tree: string,
  base: string,
  files: readonly string[],
): Promise<boolean> {
  const names = await expandedWorkspaces(tree, base, files);
  if (names.length === 0) return false;
  const text = await gitText(tree, ["show", "HEAD:scripts/package.json"]);
  const manifest = scriptManifest.parse(JSON.parse(text));
  const specs = { ...manifest.dependencies, ...manifest.devDependencies };
  return names.some((name) => specs[name]?.startsWith("workspace:") === true);
}

// Selection only. An implementation whose own tests are excluded can still
// enter the coverage denominator through a newly imported helper.
export async function scriptCoverageTasks(
  tree: string,
  base: string,
  files: readonly string[],
  platform: NodeJS.Platform,
): Promise<string[]> {
  // Some coverage fixtures require POSIX paths (AI-2465).
  if (platform !== "linux" && platform !== "darwin") return [];
  if (await expandsDependency(tree, base, files)) return ["//#script-coverage"];
  const tests = files.filter((file) => scriptTest.test(file));
  if (tests.length === 0) return [];
  const imports = await addedScriptImports(tree, base, files);
  if (imports.length === 0) return [];
  const text = await gitText(tree, ["show", "HEAD:" + UNCOVERED_FILE]);
  const excluded = new Set(parseUncoveredTests(text).map(({ file }) => file));
  if (tests.every((file) => excluded.has(file))) return [];
  const subjects = new Set(
    [...excluded].map((file) => file.replace(/\.(?:spec|test)\.tsx?$/u, "")),
  );
  return imports.some(
    ({ file, target }) =>
      !excluded.has(file) && subjects.has(target.replace(/\.tsx?$/u, "")),
  )
    ? ["//#script-coverage"]
    : [];
}
