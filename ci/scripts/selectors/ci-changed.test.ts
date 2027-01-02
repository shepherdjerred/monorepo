import { expect, test } from "vitest";
import {
  fixedCorpusForcesLane,
  globalPaths,
  lanePaths,
  selectorPathsForLane,
} from "../migration-core.ts";
import { ensureAncestor } from "./ensure-ancestor.ts";

const HEAD_COMMIT = "a".repeat(40);
const BASE_COMMIT = "b".repeat(40);

test("accepts a change base already present in the checkout", async () => {
  const commands: string[][] = [];
  const valid = await ensureAncestor(
    BASE_COMMIT,
    "HEAD",
    async (command) => {
      commands.push([...command]);
      return { exitCode: 0, stdout: "" };
    },
    true,
  );
  expect(valid).toBe(true);
  expect(commands).toEqual([
    ["git", "cat-file", "-e", `${BASE_COMMIT}^{commit}`],
    ["git", "merge-base", "--is-ancestor", BASE_COMMIT, "HEAD"],
  ]);
});

test("does not fetch history for an invalid PR change base", async () => {
  const commands: string[][] = [];
  const valid = await ensureAncestor(
    BASE_COMMIT,
    "HEAD",
    async (command) => {
      commands.push([...command]);
      return { exitCode: 1, stdout: "" };
    },
    false,
  );
  expect(valid).toBe(false);
  expect(commands).toEqual([
    ["git", "cat-file", "-e", `${BASE_COMMIT}^{commit}`],
  ]);
});

test("does not fetch history from a complete checkout", async () => {
  const commands: string[][] = [];
  const valid = await ensureAncestor(
    BASE_COMMIT,
    "HEAD",
    async (command) => {
      commands.push([...command]);
      return command[1] === "cat-file"
        ? { exitCode: 1, stdout: "" }
        : { exitCode: 0, stdout: "false\n" };
    },
    true,
  );
  expect(valid).toBe(false);
  expect(commands.at(-1)).toEqual([
    "git",
    "rev-parse",
    "--is-shallow-repository",
  ]);
});

test("rejects a shallow checkout without a usable head commit", async () => {
  const valid = await ensureAncestor(
    BASE_COMMIT,
    "HEAD",
    async (command) => {
      if (command[1] === "cat-file") return { exitCode: 1, stdout: "" };
      return command[2] === "--is-shallow-repository"
        ? { exitCode: 0, stdout: "true\n" }
        : { exitCode: 0, stdout: "invalid\n" };
    },
    true,
  );
  expect(valid).toBe(false);
});

test("deepens only until the base becomes a verified ancestor", async () => {
  const fetches: string[][] = [];
  const valid = await ensureAncestor(
    BASE_COMMIT,
    "HEAD",
    async (command) => {
      if (command[1] === "cat-file" || command[1] === "merge-base") {
        return { exitCode: fetches.length === 2 ? 0 : 1, stdout: "" };
      }
      if (command[2] === "--is-shallow-repository") {
        return { exitCode: 0, stdout: "true\n" };
      }
      if (command[1] === "rev-parse") {
        return { exitCode: 0, stdout: `${HEAD_COMMIT}\n` };
      }
      fetches.push([...command]);
      return { exitCode: 0, stdout: "" };
    },
    true,
  );
  expect(valid).toBe(true);
  expect(fetches.map((command) => command[3])).toEqual([
    "--deepen=32",
    "--deepen=128",
  ]);
  expect(fetches[0]?.at(-1)).toBe(HEAD_COMMIT);
  // A filtered fetch makes the workspace a partial clone, and Git then rewrites
  // every local object into a new pack (the whole golden checkout).
  for (const fetch of fetches)
    expect(fetch.some((argument) => argument.startsWith("--filter"))).toBe(
      false,
    );
});

test("runs conservatively when a bounded history fetch fails", async () => {
  const commands: string[][] = [];
  const valid = await ensureAncestor(
    BASE_COMMIT,
    "HEAD",
    async (command) => {
      commands.push([...command]);
      if (command[1] === "cat-file") return { exitCode: 1, stdout: "" };
      if (command[2] === "--is-shallow-repository") {
        return { exitCode: 0, stdout: "true\n" };
      }
      return command[1] === "rev-parse"
        ? { exitCode: 0, stdout: `${HEAD_COMMIT}\n` }
        : { exitCode: 1, stdout: "" };
    },
    true,
  );
  expect(valid).toBe(false);
  expect(commands.at(-1)?.[3]).toBe("--deepen=32");
});

test("stops after bounded deepening when the base stays unreachable", async () => {
  const fetches: string[][] = [];
  const valid = await ensureAncestor(
    BASE_COMMIT,
    "HEAD",
    async (command) => {
      if (command[1] === "cat-file") return { exitCode: 1, stdout: "" };
      if (command[2] === "--is-shallow-repository") {
        return { exitCode: 0, stdout: "true\n" };
      }
      if (command[1] === "rev-parse") {
        return { exitCode: 0, stdout: `${HEAD_COMMIT}\n` };
      }
      fetches.push([...command]);
      return { exitCode: 0, stdout: "" };
    },
    true,
  );
  expect(valid).toBe(false);
  expect(fetches.map((command) => command[3])).toEqual([
    "--deepen=32",
    "--deepen=128",
    "--deepen=512",
  ]);
});

test("all expected deployment lanes are modeled", () => {
  expect(Object.keys(lanePaths)).toContain("sites");
  expect(Object.keys(lanePaths)).toContain("ci-base");
  expect(Object.keys(lanePaths)).toContain("ci-playwright");
  expect(lanePaths["sites"]?.length).toBeGreaterThan(
    lanePaths["site-resume"]?.length ?? 0,
  );
});

test("the shared toolchain selects the browser lane", () => {
  expect(selectorPathsForLane("playwright")).toEqual(
    expect.arrayContaining([
      "scripts/ci/verify/page-dates.ts",
      "scripts/ci/verify/toolchain.ts",
    ]),
  );
});

test("native lanes separate product changes and share infrastructure changes", () => {
  const hkctlPaths = selectorPathsForLane("hkctl-native");
  const vitalsPaths = selectorPathsForLane("machine-vitals-native");
  const taskNotesPaths = selectorPathsForLane("tasknotes-native");
  expect(hkctlPaths).toContain("packages/hkctl");
  expect(hkctlPaths).not.toContain("packages/tasknotes-macos");
  expect(vitalsPaths).toContain("packages/macos-machine-vitals");
  expect(vitalsPaths).not.toContain("packages/tasknotes-macos");
  expect(taskNotesPaths).toContain("packages/facet-protocol");
  expect(taskNotesPaths).toContain("packages/tasknotes-macos");
  expect(taskNotesPaths).toContain("packages/tasknotes-server");
  expect(taskNotesPaths).not.toContain("packages/tasknotes-core");
  for (const sharedPath of [
    "packages/woodpecker-config-extension/src",
    "ci/scripts/macos/macos-native-preflight.ts",
    ".mise.toml",
    ".xcode-version",
    "packages/homelab/mac-ci",
  ]) {
    expect(hkctlPaths).toContain(sharedPath);
    expect(vitalsPaths).toContain(sharedPath);
    expect(taskNotesPaths).toContain(sharedPath);
  }
});

test("forces every runtime-selected fixed-corpus lane", () => {
  const environment = {
    CI_IO_FIXED_CORPUS: "true",
    CI_COMMIT_BRANCH: "main",
  };
  for (const lane of ["docker-e2e", "images", "tofu"]) {
    expect(fixedCorpusForcesLane(lane, environment)).toBe(true);
  }
  for (const lane of ["argocd", "helm", "sites"]) {
    expect(fixedCorpusForcesLane(lane, environment)).toBe(false);
  }
});

test("the CDK Terrain app selects the OpenTofu lane", () => {
  expect(selectorPathsForLane("tofu")).toContain("packages/homelab-cdktn");
});

test("the CDK Terrain app and provider pins select every OpenTofu lane", () => {
  for (const lane of ["tofu", "tofu-platforms"]) {
    const paths = selectorPathsForLane(lane);
    expect(paths, lane).toContain("packages/homelab-cdktn");
    expect(paths, lane).toContain(
      "packages/homelab/src/tofu/provider-versions.json",
    );
  }
});

test("a synthesized zone or bucket still selects the site that depends on it", () => {
  const paths = selectorPathsForLane("site-statically-typed");
  for (const stack of ["cloudflare", "seaweedfs"])
    expect(paths).toContain(`packages/homelab/src/tofu/${stack}/main.tf.json`);
  // The cloudflare stack is a directory of sources; seaweedfs is one file.
  expect(paths).toContain("packages/homelab-cdktn/src/stacks/cloudflare");
  expect(paths).toContain("packages/homelab-cdktn/src/stacks/seaweedfs.ts");
});

test("the registries the cloudflare stack is synthesized from select the OpenTofu lane", () => {
  const paths = selectorPathsForLane("tofu");
  for (const registry of ["domain-registry", "platform-model"])
    for (const extension of ["json", "ts"])
      expect(paths).toContain(`packages/homelab/src/${registry}.${extension}`);
});

test("site-scout excludes global CI inputs and uses exact release libraries", () => {
  const paths = selectorPathsForLane("site-scout");
  const globalPathSet = new Set<string>(globalPaths);
  expect(paths).toBeDefined();
  expect(paths?.filter((path) => globalPathSet.has(path))).toEqual([]);
  expect(paths).not.toContain("scripts/lib");
  expect(paths).toContain("config/analytics-sites.json");
  expect(paths).toContain("ci/scripts/selection/playwright-gate-inputs.ts");
  expect(paths).toContain("scripts/release/publish-scout-site-archives.ts");
  for (const stage of ["beta", "prod"]) {
    expect(paths).toContain(
      `packages/delivery/registrations/specialized/scout-${stage}/environment.json`,
    );
  }
  expect(paths?.filter((path) => path.startsWith("scripts/lib/"))).toEqual([
    "scripts/lib/run.ts",
    "scripts/lib/scout/scout-release-entrypoints.ts",
    "scripts/lib/s3-static-site.ts",
    "scripts/lib/scout/scout-release-state.ts",
    "scripts/lib/scout/scout-archive.ts",
    "scripts/lib/scout/scout-analytics-config.ts",
    "scripts/lib/scout/scout-inbox-archive.ts",
  ]);
});

// The handoff helpers are global because they are the seam between the image
// lane that writes the digests and every release step that reads them: a
// commit touching only one side would otherwise select neither.
test("other lanes retain global CI inputs", () => {
  const helmPaths = selectorPathsForLane("helm");
  for (const globalInput of [
    "packages/woodpecker-config-extension/src",
    "scripts/lib/ci/ci-handoff.ts",
    "scripts/lib/ci/published-image-release.ts",
    "scripts/lib/ci/ci-artifact.ts",
    "scripts/lib/ci/ci-environment.ts",
  ]) {
    expect(globalPaths).toContain(globalInput);
    expect(helmPaths).toContain(globalInput);
  }
  expect(selectorPathsForLane("unknown")).toBeUndefined();
});

test("release lanes include their complete imported helper closure", () => {
  expect(selectorPathsForLane("site-ts-mc-docs")).toContain(
    "packages/storm-theme",
  );
  expect(selectorPathsForLane("site-ts-mc-docs")).toContain(
    "packages/the-storm/plugin/modules/essentials/src/main/resources/guides/field-guides.yml",
  );
  expect(selectorPathsForLane("site-ts-mc-docs")).toContain(
    "packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml",
  );
  expect(lanePaths["helm"]).toContain(
    "packages/homelab/scripts/helm/helm-release-core.ts",
  );
  expect(lanePaths["helm"]).toContain(
    "packages/homelab/scripts/helm/helm-chartmuseum-inventory.ts",
  );
  expect(lanePaths["helm"]).toContain(
    "packages/homelab/scripts/helm/helm-delivery-publication.ts",
  );
  expect(lanePaths["helm"]).toContain("scripts/lib/transient.ts");
  expect(lanePaths["helm"]).toContain("scripts/lib/transient-error.ts");
  expect(lanePaths["helm"]).toContain("packages/ops-model");
  expect(lanePaths["argocd"]).toContain("packages/ops-model");
  for (const lane of ["ci-base", "ci-playwright"]) {
    expect(lanePaths[lane]).toContain("ci/scripts/images/bake-retry.ts");
    expect(lanePaths[lane]).toContain(
      "ci/scripts/images/build-ci-image-core.ts",
    );
    expect(lanePaths[lane]).toContain("ci/scripts/reporting/buildkit-env.ts");
    expect(lanePaths[lane]).toContain(
      "ci/scripts/images/update-ci-image-pin-core.ts",
    );
    expect(lanePaths[lane]).toContain(
      "ci/scripts/images/ci-image-promotion-outcome.ts",
    );
    expect(lanePaths[lane]).toContain("ci/scripts/images/ci-build-context.ts");
    expect(lanePaths[lane]).toContain(
      "scripts/lib/ci/image-runtime-digests.ts",
    );
  }
});

test("Glitter Boys archives track the site and reviewed launcher publication inputs", () => {
  const paths = selectorPathsForLane("site-glitter-boys");
  expect(paths).toContain("packages/glitter-boys");
  expect(paths).toContain("packages/astro-opengraph-images");
  expect(paths).toContain(
    "packages/glitter-boys-launcher/published-release.json",
  );
  expect(paths).toContain(
    "packages/glitter-boys-launcher/scripts/public-release.ts",
  );
  expect(paths).toContain(
    "packages/glitter-boys-launcher/scripts/release-manifest.ts",
  );
  expect(paths).toContain(
    "packages/glitter-boys-launcher/assets/LuckiestGuy-Regular.ttf",
  );
  expect(paths).toContain(
    "packages/glitter-boys-launcher/assets/AtkinsonHyperlegible-Regular.ttf",
  );
  expect(paths).toContain("scripts/checks/check-built-internal-links.ts");
  expect(paths).not.toContain("packages/glitter-boys-launcher/crates");
});
