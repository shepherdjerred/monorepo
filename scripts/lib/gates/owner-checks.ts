import type { WorkspacePackage } from "../../checks/staged-package-quality.ts";
import { isTestPath } from "../../tools/quality-ratchet-files.ts";

const HOME_INPUTS = new Set([
  "packages/alert-dashboard/src/client/home-page.tsx",
  "packages/alert-dashboard/src/client/core-module.ts",
  "packages/alert-dashboard/src/client/external-links.ts",
  "packages/alert-dashboard/src/client/shell.tsx",
  "packages/alert-dashboard/src/client/ops/home-overview.tsx",
  "packages/alert-dashboard/src/client/ops/home-signals.ts",
  "packages/alert-dashboard/src/client/ops/ops-ui.tsx",
  "packages/alert-dashboard/src/client/platform/registry.tsx",
  "packages/alert-dashboard/src/modules/tracker/client.tsx",
  "packages/alert-dashboard/src/styles/globals.css",
  "packages/alert-dashboard/src/styles/platform.css",
  "packages/alert-dashboard/src/styles/primitives.css",
  "packages/alert-dashboard/src/styles/tables.css",
  "packages/alert-dashboard/e2e/helpers.ts",
  "packages/alert-dashboard/e2e/home-checks.txt",
  "packages/alert-dashboard/e2e/shell.spec.ts",
  "packages/alert-dashboard/e2e/volume.spec.ts",
  "packages/alert-dashboard/e2e/server.ts",
  "packages/alert-dashboard/playwright.config.ts",
]);

function hubHomeInput(file: string): boolean {
  return (
    HOME_INPUTS.has(file) ||
    (file.startsWith("packages/alert-dashboard/src/client/periodic-table/") &&
      clientSource(file))
  );
}

function flagsReviewInput(file: string): boolean {
  return (
    file === "packages/flags/src/client/views/review.browser.test.tsx" ||
    file === "packages/flags/vitest.browser.config.ts" ||
    (file.startsWith("packages/flags/src/client/") &&
      (clientSource(file) || (file.endsWith(".css") && !isTestPath(file))))
  );
}

function mailOutboxInput(file: string): boolean {
  return (
    file === "packages/mail/src/client/router.browser.test.tsx" ||
    file === "packages/mail/vitest.browser.config.ts" ||
    (file.startsWith("packages/mail/src/client/") && clientSource(file))
  );
}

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
const DELIVERY = "@shepherdjerred/delivery";
const FILTER_SCRIPT = "test:e2e:filters";
const KEYBOARD_INPUTS = new Set([
  "packages/artifacts/src/client/app.tsx",
  "packages/artifacts/e2e/canvas.desktop.spec.ts",
  "packages/artifacts/e2e/improvements.desktop.spec.ts",
  "packages/artifacts/e2e/review-keyboard.spec.ts",
  "packages/artifacts/e2e/shell.spec.ts",
]);

const FILTER_INPUTS = new Set([
  "packages/delivery/e2e/lists.spec.ts",
  "packages/delivery/e2e/navigation.spec.ts",
  "packages/delivery/e2e/overview.spec.ts",
  "packages/delivery/e2e/pipelines.spec.ts",
  "packages/delivery/e2e/vocabulary.spec.ts",
  "packages/delivery/e2e/helpers.ts",
  "packages/delivery/e2e/harness.ts",
  "packages/delivery/e2e/server.ts",
  "packages/delivery/e2e/trpc.ts",
  "packages/delivery/playwright.config.ts",
  "packages/delivery/scripts/run-playwright.ts",
  "packages/console-ui/src/components/data/filter-bar.tsx",
  "packages/console-ui/src/components/pickers/anchored-combobox.tsx",
  "packages/console-ui/src/components/pickers/combobox.tsx",
  "packages/console-ui/src/components/pickers/combobox-input.tsx",
  "packages/console-ui/src/components/pickers/combobox-list.tsx",
  "packages/console-ui/src/components/pickers/combobox-state.ts",
]);

function clientSource(file: string): boolean {
  return /\.tsx?$/u.test(file) && !file.endsWith(".d.ts") && !isTestPath(file);
}

function deliveryFilterInput(file: string): boolean {
  return (
    FILTER_INPUTS.has(file) ||
    (file.startsWith("packages/delivery/src/client/routes/") &&
      clientSource(file))
  );
}

function artifactsKeyboardInput(file: string): boolean {
  if (KEYBOARD_INPUTS.has(file)) return true;
  return (
    (file.startsWith("packages/artifacts/src/client/pages/") ||
      file.startsWith("packages/artifacts/src/client/shell/")) &&
    clientSource(file)
  );
}

const checks = [
  {
    directory: "packages/alert-dashboard",
    name: "@shepherdjerred/alert-dashboard",
    script: "test:e2e:home",
    matches: hubHomeInput,
  },
  {
    directory: "packages/flags",
    name: "@shepherdjerred/flags",
    script: "test:browser:review",
    matches: flagsReviewInput,
  },
  {
    directory: "packages/mail",
    name: "@shepherdjerred/mail",
    script: "test:browser:outbox",
    matches: mailOutboxInput,
  },
  // A JS-only entry change can put component CSS before the layer declaration.
  { directory: "packages/media", script: "build", matches: mediaClientInput },
  {
    directory: "packages/artifacts",
    name: ARTIFACTS,
    script: KEYBOARD_SCRIPT,
    matches: artifactsKeyboardInput,
  },
  {
    directory: "packages/delivery",
    name: DELIVERY,
    script: FILTER_SCRIPT,
    matches: deliveryFilterInput,
  },
];

export function isOwnerBrowserTask(task: string): boolean {
  return checks.some(
    ({ name, script }) => name !== undefined && task === `${name}#${script}`,
  );
}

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
