#!/usr/bin/env bun
/**
 * Unified first-party service & Hub module scaffolder + mechanical activation.
 *
 *   bun scripts/misc/new-service.ts --kind module --name runbooks
 *   bun scripts/misc/new-service.ts --kind console --name notes --port 7490 --host notes
 *   bun scripts/misc/new-service.ts --kind web --name notes --port 7490 --host notes
 *   bun scripts/misc/new-service.ts --kind worker --name jobs --port 7491
 *   bun scripts/misc/new-service.ts --kind console --runtime rust --name blob-ui --port 7492 --host blob-ui
 *   bun scripts/misc/new-service.ts --activate notes
 */
import path from "node:path";
import { $ } from "bun";
import { format } from "oxfmt";
import { buildScaffoldPlan } from "@shepherdjerred/ops-model/service-scaffold/index.ts";
import type { ResolvedServiceScaffoldSpec } from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import {
  formatChecklist,
  registrationFindings,
} from "../checks/service-registration.ts";
import {
  loadImageTargets,
  loadRegistrationInputs,
} from "../checks/service-registration/inputs.ts";
import {
  DEFAULT_BAKE_PATH,
  renderBakeConfig,
  serializeBakeConfig,
} from "../../ci/scripts/images/bake/config.ts";
import { validatePackageName } from "./migration-core.ts";
import {
  activateService,
  addCatalogEdges,
  bumpRevisionIdsForV2Paths,
  type CatalogEdge,
} from "./new-service-activate.ts";
import { activationConstant, serviceFiles } from "./new-service-files.ts";
import {
  hubModuleFiles,
  hubModuleRegistrationEdits,
} from "./new-service-module.ts";
import { parseCliCommand } from "./new-service-options.ts";
import {
  deriveServicesJsonFromCatalog,
  registrationEdits,
} from "./new-service-registrations.ts";
import { loadCollisionContext, readBasePins } from "./new-service/env.ts";
import type { ErrorsProjectSeedInfo } from "./new-service/k8s.ts";
import { computeErrorsProjectSeed } from "./new-service/registration-helpers.ts";

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..", "..");
export const DOCKERHUB_SYNTH_OUTPUT =
  "packages/homelab/src/tofu/dockerhub/main.tf.json";
const FORMATTED = /\.(?:tsx?|json|html)$/u;

/** Formats with this repository's oxfmt configuration. */
export async function formatGeneratedFile(
  file: string,
  text: string,
): Promise<string> {
  if (file === DEFAULT_BAKE_PATH || !FORMATTED.test(file)) return text;
  const configured = path.join(REPOSITORY_ROOT, file);
  const result = await format(configured, text, {
    printWidth: 80,
    sortPackageJson: false,
  });
  if (result.errors.length > 0) {
    throw new Error(
      `oxfmt failed on ${file}: ${result.errors[0]?.message ?? "unknown error"}`,
    );
  }
  return result.code;
}

async function resolveErrorsSeed(
  root: string,
  options: ResolvedServiceScaffoldSpec,
): Promise<ErrorsProjectSeedInfo | undefined> {
  if (!options.errors || options.kind === "module") return undefined;
  const seedFile = path.join(
    root,
    "packages/errors/src/infrastructure/seed-projects.ts",
  );
  if (!(await Bun.file(seedFile).exists())) return undefined;
  return computeErrorsProjectSeed(
    await Bun.file(seedFile).text(),
    options.name,
  );
}

/**
 * Writes the service or Hub module into `root` and returns all created or
 * updated relative file paths. Nothing is written until every edit succeeds.
 */
export async function scaffoldService(
  root: string,
  options: ResolvedServiceScaffoldSpec,
): Promise<string[]> {
  validatePackageName(options.name);
  if (options.kind === "module") {
    return scaffoldHubModule(root, options);
  }

  const errorsSeed = await resolveErrorsSeed(root, options);
  const created = serviceFiles(options, await readBasePins(root), errorsSeed);
  for (const file of Object.keys(created)) {
    if (await Bun.file(path.join(root, file)).exists()) {
      throw new Error(`${file} already exists`);
    }
  }

  const edited: Record<string, string> = {};
  for (const edit of registrationEdits(options, errorsSeed)) {
    const targetPath = path.join(root, edit.file);
    if (!(await Bun.file(targetPath).exists())) {
      throw new Error(`Required registration file missing: ${edit.file}`);
    }
    const text = await Bun.file(targetPath).text();
    const next = edit.apply(text);
    edited[edit.file] = await formatGeneratedFile(
      edit.file,
      edit.json === "expanded"
        ? JSON.stringify(JSON.parse(next), undefined, 2)
        : next,
    );
  }

  const catalogText = edited["packages/ops-model/catalog-document.json"];
  if (catalogText !== undefined) {
    edited["packages/ops-model/services.json"] = await formatGeneratedFile(
      "packages/ops-model/services.json",
      deriveServicesJsonFromCatalog(catalogText),
    );
  }

  const { IMAGE_TARGET_REGISTRY } = await loadImageTargets(root);
  edited[DEFAULT_BAKE_PATH] = serializeBakeConfig(
    renderBakeConfig({}, [...Object.keys(IMAGE_TARGET_REGISTRY), options.name]),
  );

  return writeScaffoldFiles(root, created, edited);
}

async function writeScaffoldFiles(
  root: string,
  created: Readonly<Record<string, string>>,
  edited: Readonly<Record<string, string>>,
): Promise<string[]> {
  const written = { ...created, ...edited };
  for (const [file, text] of Object.entries(written)) {
    await Bun.write(
      path.join(root, file),
      await formatGeneratedFile(file, text),
      { createPath: true },
    );
  }
  return Object.keys(written).toSorted();
}

async function scaffoldHubModule(
  root: string,
  options: ResolvedServiceScaffoldSpec,
): Promise<string[]> {
  const created = hubModuleFiles(options);
  for (const file of Object.keys(created)) {
    if (await Bun.file(path.join(root, file)).exists()) {
      throw new Error(`${file} already exists`);
    }
  }
  const edited: Record<string, string> = {};
  for (const edit of hubModuleRegistrationEdits(options)) {
    const text = await Bun.file(path.join(root, edit.file)).text();
    edited[edit.file] = await formatGeneratedFile(edit.file, edit.apply(text));
  }
  return writeScaffoldFiles(root, created, edited);
}

function nextSteps(options: ResolvedServiceScaffoldSpec): string[] {
  if (options.kind === "module") {
    return [
      `Hub module "${options.name}" is registered inside packages/alert-dashboard.`,
      "Verify locally:",
      "  bunx turbo run build typecheck test lint --filter=@shepherdjerred/alert-dashboard",
    ];
  }
  return [
    `Nothing deploys while ${activationConstant(options.name)} is false. Next:`,
    `  1. Verify locally: bunx turbo run build typecheck test lint --filter=@shepherdjerred/${options.name}`,
    "  2. Merge the preparation PR and wait for main's image build + catalog-reconcile.",
    `  3. Activate in a follow-up PR: toolkit service activate ${options.name}`,
  ];
}

export function cliWrittenFiles(
  scaffolded: readonly string[],
  kind: ResolvedServiceScaffoldSpec["kind"] = "web",
): string[] {
  return kind === "module"
    ? [...new Set(scaffolded)].toSorted()
    : [...new Set([...scaffolded, DOCKERHUB_SYNTH_OUTPUT])].toSorted();
}

export function postScaffoldCommands(
  root: string = REPOSITORY_ROOT,
  kind: ResolvedServiceScaffoldSpec["kind"] = "web",
): readonly { command: readonly string[]; cwd: string }[] {
  if (kind === "module") return [];
  return [
    { command: ["bun", "install"], cwd: root },
    {
      command: ["bun", "run", "--cwd", "packages/homelab-cdktn", "synth"],
      cwd: root,
    },
    {
      command: ["bun", "run", "generate:catalog"],
      cwd: path.join(root, "packages/homelab/src/cdk8s"),
    },
  ];
}

/** Parses missing prerequisite edges, plain or as Vitest `-` diff lines. */
export function parseMissingEdgesFromCatalogOutput(
  output: string,
): CatalogEdge[] {
  const edges: CatalogEdge[] = [];
  const pattern =
    /\{\s*"?dependent"?:\s*"([^"]+)",\s*"?prerequisite"?:\s*"([^"]+)",\s*"?rule"?:\s*"(any-accepted|same-or-later-order-key)",?\s*\}/gu;
  for (const match of output.replaceAll(/^-\s/gmu, "").matchAll(pattern)) {
    const dependent = match[1];
    const prerequisite = match[2];
    const rule = match[3];
    if (
      dependent !== undefined &&
      prerequisite !== undefined &&
      (rule === "any-accepted" || rule === "same-or-later-order-key")
    ) {
      edges.push({ dependent, prerequisite, rule });
    }
  }
  return edges;
}

async function runActivationPostSteps(root: string): Promise<void> {
  const cdk8sDir = path.join(root, "packages/homelab/src/cdk8s");
  const firstRun = await $`bun run generate:catalog`.cwd(cdk8sDir).nothrow();
  if (firstRun.exitCode !== 0) {
    const combined = `${firstRun.stdout.toString()}\n${firstRun.stderr.toString()}`;
    const missingEdges = parseMissingEdgesFromCatalogOutput(combined);
    if (missingEdges.length === 0) {
      throw new Error(`generate:catalog failed:\n${combined}`);
    }
    const catalogPath = path.join(
      root,
      "packages/ops-model/catalog-document.json",
    );
    const { text } = addCatalogEdges(
      await Bun.file(catalogPath).text(),
      missingEdges,
    );
    await Bun.write(
      catalogPath,
      await formatGeneratedFile(
        "packages/ops-model/catalog-document.json",
        text,
      ),
    );
    await $`bun run generate:catalog`.cwd(cdk8sDir);
  }

  const diffResult =
    await $`git status --porcelain packages/delivery/registrations/v2`
      .cwd(root)
      .nothrow();
  const modifiedV2 = diffResult.stdout
    .toString()
    .split("\n")
    .filter((line) => line.startsWith(" M ") || line.startsWith("MM "))
    .map((line) => line.slice(3).trim());

  if (modifiedV2.length > 0) {
    const catalogPath = path.join(
      root,
      "packages/ops-model/catalog-document.json",
    );
    const { text, bumped } = bumpRevisionIdsForV2Paths(
      await Bun.file(catalogPath).text(),
      modifiedV2,
    );
    if (bumped.length > 0) {
      await Bun.write(
        catalogPath,
        await formatGeneratedFile(
          "packages/ops-model/catalog-document.json",
          text,
        ),
      );
      await $`bun run generate:catalog`.cwd(cdk8sDir);
    }
  }
}

async function runActivateCli(
  name: string,
  dryRun: boolean,
  json: boolean,
): Promise<void> {
  if (dryRun) {
    const payload = {
      action: "activate",
      name,
      message: `Would activate ${name}, regenerate catalog/services.json, insert prerequisite edges, bump modified v2 revisions, and run check-service-registration.`,
    };
    console.log(json ? JSON.stringify(payload, undefined, 2) : payload.message);
    return;
  }
  const plan = await activateService(
    REPOSITORY_ROOT,
    name,
    formatGeneratedFile,
  );
  await runActivationPostSteps(REPOSITORY_ROOT);
  const findings = registrationFindings(
    await loadRegistrationInputs(REPOSITORY_ROOT),
  );
  if (findings.length > 0) {
    throw new Error(
      `Service registration is incomplete after activation:\n\n${formatChecklist(findings)}`,
    );
  }
  console.log(
    json
      ? JSON.stringify(plan, undefined, 2)
      : [
          `Activated service ${name}; review the diff before committing:`,
          ...plan.files.map((file) => `  ${file}`),
        ].join("\n"),
  );
}

async function runDryRunNewCli(
  options: ResolvedServiceScaffoldSpec,
  json: boolean,
): Promise<void> {
  const plan = buildScaffoldPlan(
    options,
    await loadCollisionContext(REPOSITORY_ROOT),
  );
  if (json) {
    console.log(JSON.stringify(plan, undefined, 2));
    return;
  }
  const collisionLines =
    plan.collisions.length > 0
      ? [
          "  Collisions:",
          ...plan.collisions.map((c) => `    [${c.severity}] ${c.message}`),
        ]
      : ["  Collisions: none"];
  console.log(
    [
      `Scaffold plan for ${plan.spec.name} (${plan.spec.kind}, ${plan.spec.runtime}):`,
      `  Command: ${plan.command}`,
      ...collisionLines,
      `  Files to create (${String(plan.filesToCreate.length)}):`,
      ...plan.filesToCreate.map((f) => `    + ${f.path}`),
      `  Files to patch (${String(plan.filesToPatch.length)}):`,
      ...plan.filesToPatch.map((f) => `    ~ ${f.path}`),
    ].join("\n"),
  );
}

async function runNewCli(
  options: ResolvedServiceScaffoldSpec,
  dryRun: boolean,
  json: boolean,
): Promise<void> {
  if (dryRun) {
    await runDryRunNewCli(options, json);
    return;
  }
  const files = await scaffoldService(REPOSITORY_ROOT, options);
  for (const step of postScaffoldCommands(REPOSITORY_ROOT, options.kind)) {
    await $`${step.command}`.cwd(step.cwd);
  }
  if (options.kind !== "module") {
    const findings = registrationFindings(
      await loadRegistrationInputs(REPOSITORY_ROOT),
    );
    if (findings.length > 0) {
      throw new Error(
        `Service registration is incomplete:\n\n${formatChecklist(findings)}`,
      );
    }
  }
  const written = cliWrittenFiles(files, options.kind);
  console.log(
    json
      ? JSON.stringify(
          {
            kind: options.kind,
            runtime: options.runtime,
            name: options.name,
            files: written,
          },
          undefined,
          2,
        )
      : [
          `Prepared ${options.kind} (${options.runtime}) ${options.name}:`,
          ...written.map((file) => `  ${file}`),
          "",
          ...nextSteps(options),
        ].join("\n"),
  );
}

async function runCli(): Promise<void> {
  const command = parseCliCommand(Bun.argv.slice(2));
  if (command.action === "activate") {
    await runActivateCli(command.name, command.dryRun, command.json);
    return;
  }
  await runNewCli(command.options, command.dryRun, command.json);
}

if (import.meta.main) {
  await runCli();
}
