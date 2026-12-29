import type { WorkspacePackage } from "../../checks/staged-package-quality.ts";
import { isTestPath } from "../../tools/quality-ratchet-files.ts";

function mediaClientInput(file: string): boolean {
  return (
    file.startsWith("packages/media/src/client/") ||
    file.startsWith("packages/media/public/") ||
    file === "packages/media/index.html" ||
    file === "packages/media/package.json" ||
    file === "packages/media/tsconfig.json" ||
    file === "packages/media/vite.config.ts" ||
    file === "packages/media/scripts/check-client-css.ts"
  );
}

const ARTIFACTS = "@shepherdjerred/artifacts";
const KEYBOARD_SCRIPT = "test:e2e:keyboard";
export const ARTIFACTS_KEYBOARD = `${ARTIFACTS}#${KEYBOARD_SCRIPT}`;
const KEYBOARD_INPUTS = new Set([
  "packages/artifacts/src/client/app.tsx",
  "packages/artifacts/e2e/canvas.desktop.spec.ts",
  "packages/artifacts/e2e/improvements.desktop.spec.ts",
  "packages/artifacts/e2e/review-keyboard.spec.ts",
  "packages/artifacts/e2e/shell.spec.ts",
]);

function artifactsKeyboardInput(file: string): boolean {
  if (KEYBOARD_INPUTS.has(file)) return true;
  return (
    (file.startsWith("packages/artifacts/src/client/pages/") ||
      file.startsWith("packages/artifacts/src/client/shell/")) &&
    /\.tsx?$/u.test(file) &&
    !file.endsWith(".d.ts") &&
    !isTestPath(file)
  );
}

const checks = [
  // A JS-only entry change can put component CSS before the layer declaration.
  { directory: "packages/media", script: "build", matches: mediaClientInput },
  {
    directory: "packages/artifacts",
    name: ARTIFACTS,
    script: KEYBOARD_SCRIPT,
    matches: artifactsKeyboardInput,
  },
];

/** Extra tasks for the submitting machine, once per affected workspace. */
export function ownerChecks(
  files: readonly string[],
  workspaces: readonly WorkspacePackage[],
): string[] {
  const tasks: string[] = [];
  for (const { directory, name, script, matches } of checks) {
    const owner = workspaces.find(
      (workspace) => workspace.directory === directory,
    );
    if (owner === undefined || (name !== undefined && owner.name !== name))
      continue;
    if (owner.scripts.has(script) && files.some((file) => matches(file))) {
      tasks.push(`${owner.name}#${script}`);
    }
  }
  return tasks;
}
