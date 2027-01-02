/**
 * Workspace-graph machinery for image selection: load the bun workspace
 * manifests and walk `workspace:*` dependency closures (plus the
 * embedded-artifact extra owners) into the directory sets each image target
 * owns. Split from select-image-targets.ts to keep both files scannable;
 * like the selector, this is dependency-free and must run under
 * `bun --no-install` before any workspace install.
 *
 * This file shapes image selection, so it is listed in GLOBAL_IMAGE_INPUTS —
 * a change here rebuilds every image (fail-safe).
 */

import { isRecord } from "../../../packages/ops-model/src/images/image-selection-lockfile.ts";

export type WorkspacePackage = {
  readonly dir: string;
  readonly workspaceDependencies: readonly string[];
};

// Extra workspace owners whose dependency closures are BAKED into an image
// beyond the primary owner's runtime closure: temporal embeds the compiled
// toolkit CLI, and the game images bake their frontend's vite build. Their
// resolved deps must join the target's lockfile/patch attribution — a
// toolkit-only or frontend-only dep bump changes the embedded artifact even
// though no file under the target's source prefixes changed.
const TARGET_EXTRA_OWNERS: Readonly<Record<string, readonly string[]>> = {
  arcade: ["@arcade/frontend", "@shepherdjerred/arcade"],
  "tasknotes-server": ["@shepherdjerred/tasknotes-web"],
  "temporal-worker": ["@shepherdjerred/toolkit"],
};

// Repository tooling: no Dockerfile copies its source, so a source edit selects
// no image. An image whose closure depends on it still installs its manifest
// and dependencies (temporal-worker's production install includes both), so
// its manifest and lockfile entries follow the install closure instead
// (targetInstallClosureDirs; select-image-targets-manifests.ts).
export const NON_IMAGE_WORKSPACE_DIRS: ReadonlySet<string> = new Set([
  "scripts/",
  "packages/script-kit/",
]);

// ops-model reaches these images only as a manifest in their install closure:
// their Dockerfiles copy none of its source, so its catalog data
// (services.json, the catalog document) cannot change their contents.
const OPS_MODEL_MANIFEST_ONLY = {
  "packages/ops-model": ["packages/ops-model/package.json"],
} as const;

// Images that send mail through `@shepherdjerred/mail/sender` copy only the
// sender, the shared contract it types against, and the console kit's typed
// caller. The rest of mail (its server, console and their dependencies, such
// as ops-model's catalog data) is install closure only.
const MAIL_SENDER_SOURCES = {
  "packages/mail": [
    "packages/mail/package.json",
    "packages/mail/src/sender/",
    "packages/mail/src/shared/",
  ],
  "packages/console-server": [
    "packages/console-server/package.json",
    "packages/console-server/src/",
  ],
  "packages/console-client": ["packages/console-client/package.json"],
} as const;

// Some images copy only shared contracts from a workspace. Dependency fingerprints
// still use the entire closure; source selection follows the copied files.
// select-image-targets-dockerfiles.test.ts fails if a Dockerfile copies a file
// these lists leave out.
export const PARTIAL_WORKSPACE_SOURCE_INPUTS: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  arcade: OPS_MODEL_MANIFEST_ONLY,
  media: {
    ...OPS_MODEL_MANIFEST_ONLY,
    ...MAIL_SENDER_SOURCES,
    "packages/console-ui": ["packages/console-ui/package.json"],
  },
  "scout-for-lol": {
    "packages/ops-clients": [
      "packages/ops-clients/package.json",
      "packages/ops-clients/src/support/",
    ],
    "packages/ops-model": [
      "packages/ops-model/package.json",
      "packages/ops-model/src/support/",
    ],
  },
  "storm-brain": OPS_MODEL_MANIFEST_ONLY,
  streambot: OPS_MODEL_MANIFEST_ONLY,
  "storm-account": {
    "packages/the-storm": [
      "packages/the-storm/package.json",
      "packages/the-storm/contracts/player-settings.json",
    ],
  },
  "storm-forum": {
    "packages/ops-model": [
      "packages/ops-model/package.json",
      "packages/ops-model/src/",
    ],
    "packages/the-storm": [
      "packages/the-storm/package.json",
      "packages/the-storm/public-status.json",
    ],
  },
  "temporal-worker": {
    "packages/mail": MAIL_SENDER_SOURCES["packages/mail"],
    "packages/console-client": MAIL_SENDER_SOURCES["packages/console-client"],
    "packages/the-storm": [
      "packages/the-storm/package.json",
      "packages/the-storm/maintenance-status.json",
      "packages/the-storm/promotion/",
      "packages/the-storm/tools/changelogs/",
      "packages/the-storm/server/owned/plugins/TheStorm/plot-reconcile.json",
      "packages/the-storm/server/owned/plugins/TheStorm/fountain-reconcile.json",
      "packages/the-storm/server/owned/plugins/TheStorm/rwf-archive.json",
      "packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml",
      "packages/the-storm/server/owned/plugins/TheStorm/updates.json",
    ],
    "packages/homelab": [
      "packages/homelab/package.json",
      "packages/homelab/src/apple-apps.ts",
      "packages/homelab/src/apple-apps-schemas.ts",
      "packages/homelab/src/apple-apps.json",
      "packages/homelab/src/domain-registry.ts",
      "packages/homelab/src/domain-registry.json",
      "packages/homelab/src/node-addresses.ts",
      "packages/homelab/scripts/**/*.ts",
      "packages/homelab/scripts/git-recovery/bundle_history.py",
      "packages/homelab/src/application-release-contract.ts",
      "packages/homelab/src/delivery-*.ts",
      "packages/homelab/src/renovate-verification-policy.ts",
      "packages/homelab/src/static-site-delivery-ownership.ts",
      "packages/homelab/src/minecraft-delivery-receipt.schema.json",
      "packages/homelab/src/cdk8s/scripts/delivery/worker-pool-template.ts",
      "packages/homelab/src/cdk8s/scripts/onepassword/audit-consumption.ts",
      "packages/homelab/src/cdk8s/src/argocd-application-readiness.ts",
      "packages/homelab/src/cdk8s/src/scout-release-budgets.ts",
      "packages/homelab/src/cdk8s/src/temporal-release-budgets.ts",
    ],
  },
};

export const pathMatchesPrefix = (path: string, prefix: string): boolean =>
  prefix.includes("*")
    ? new Bun.Glob(prefix).match(path)
    : prefix.endsWith("/")
      ? path.startsWith(prefix)
      : path === prefix;

function workspaceSourceMatches(
  target: string,
  dir: string,
  path: string,
): boolean {
  const inputs = PARTIAL_WORKSPACE_SOURCE_INPUTS[target]?.[dir] ?? [`${dir}/`];
  return inputs.some((prefix) => pathMatchesPrefix(path, prefix));
}

export function workspaceSourceChanges(
  changedPaths: readonly string[],
  owners: Readonly<Record<string, string>>,
  packages: ReadonlyMap<string, WorkspacePackage>,
): { target: string; path: string; dir: string }[] {
  const changes = [];
  for (const [target, owner] of Object.entries(owners)) {
    const dirs = targetClosureDirs(target, owner, packages);
    for (const path of changedPaths) {
      const dir = dirs.find((candidate) =>
        workspaceSourceMatches(target, candidate, path),
      );
      if (dir !== undefined) changes.push({ target, path, dir });
    }
  }
  return changes;
}

function stringArray(value: unknown, label: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error(`${label} must be an array of strings`);
  }
  return value;
}

function workspaceDependencyNames(raw: Record<string, unknown>): string[] {
  const names = new Set<string>();
  for (const field of [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ]) {
    const dependencies = raw[field];
    if (dependencies === undefined) {
      continue;
    }
    if (!isRecord(dependencies)) {
      throw new Error(`${field} must be an object`);
    }
    for (const [name, version] of Object.entries(dependencies)) {
      if (typeof version === "string" && version.startsWith("workspace:")) {
        names.add(name);
      }
    }
  }
  return [...names];
}

export async function loadWorkspaces(
  repoRoot: string,
): Promise<Map<string, WorkspacePackage>> {
  const rootRaw: unknown = JSON.parse(
    await Bun.file(`${repoRoot}/package.json`).text(),
  );
  if (!isRecord(rootRaw)) {
    throw new Error("root package.json must contain an object");
  }
  const workspaceDirs = stringArray(rootRaw["workspaces"], "workspaces");
  const packages = new Map<string, WorkspacePackage>();
  for (const dir of workspaceDirs) {
    const raw: unknown = JSON.parse(
      await Bun.file(`${repoRoot}/${dir}/package.json`).text(),
    );
    if (!isRecord(raw) || typeof raw["name"] !== "string") {
      throw new Error(`${dir}/package.json must contain a string name`);
    }
    packages.set(raw["name"], {
      dir: `${dir}/`,
      workspaceDependencies: workspaceDependencyNames(raw),
    });
  }
  return packages;
}

export function dependencyClosure(
  owner: string,
  packages: ReadonlyMap<string, WorkspacePackage>,
): Set<string> {
  const closure = new Set<string>();
  const pending = [owner];
  while (pending.length > 0) {
    const name = pending.pop();
    if (name === undefined || closure.has(name)) {
      continue;
    }
    const pkg = packages.get(name);
    if (pkg === undefined) {
      throw new Error(`image owner workspace does not exist: ${name}`);
    }
    closure.add(name);
    pending.push(...pkg.workspaceDependencies);
  }
  return closure;
}

/**
 * Workspace dirs whose resolved dependencies shape the target's image: the
 * primary owner's closure plus any TARGET_EXTRA_OWNERS closures (embedded
 * artifacts like the compiled toolkit CLI and baked frontend builds).
 */
export function targetClosureDirs(
  target: string,
  owner: string,
  packages: ReadonlyMap<string, WorkspacePackage>,
): string[] {
  return targetInstallClosureDirs(target, owner, packages).filter(
    (dir) => !NON_IMAGE_WORKSPACE_DIRS.has(`${dir}/`),
  );
}

/**
 * Every workspace dir in the target's install closure, including repository
 * tooling whose manifest the install projects but whose source no image
 * copies.
 */
export function targetInstallClosureDirs(
  target: string,
  owner: string,
  packages: ReadonlyMap<string, WorkspacePackage>,
): string[] {
  const names = dependencyClosure(owner, packages);
  for (const extra of TARGET_EXTRA_OWNERS[target] ?? []) {
    for (const name of dependencyClosure(extra, packages)) {
      names.add(name);
    }
  }
  return [...names].map((name) => {
    const pkg = packages.get(name);
    if (pkg === undefined) {
      throw new Error(`workspace disappeared while selecting images: ${name}`);
    }
    return pkg.dir.replace(/\/$/, "");
  });
}
