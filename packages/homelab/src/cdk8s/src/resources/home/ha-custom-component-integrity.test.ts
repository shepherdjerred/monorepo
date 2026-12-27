import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { fetchGithubTagArchive } from "@shepherdjerred/homelab/cdk8s/src/github-tag-archive.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  createHaCustomComponentsInitContainer,
  HA_CUSTOM_COMPONENTS,
} from "./ha-custom-components.ts";

/**
 * HA custom-component tarball integrity check.
 *
 * The `ha-custom-components` image build verifies each pinned custom-component
 * and frontend plugin release tarball against its recorded SHA-256 before
 * extracting it into `/components`. If a component's version and hash diverge,
 * the image build fails with a sha256 mismatch.
 *
 * Renovate bumps each version string automatically but cannot refresh the
 * matching hash or `components.json`, so this test verifies both offline
 * manifest parity and (in CI) upstream tarball integrity + patch dry-runs.
 */

const IMAGE_COMPONENTS_PATH = path.resolve(
  import.meta.dir,
  "../../../../../images/ha-custom-components/components.json",
);

const BakedComponentSchema = z.strictObject({
  repo: z.string(),
  version: z.string(),
  sha256: z.string(),
  install: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("custom_components"),
      slug: z.string(),
      patches: z.array(z.string()).optional(),
    }),
    z.strictObject({
      kind: z.literal("www_community"),
      slug: z.string(),
      files: z.array(z.string()),
    }),
  ]),
});

describe("HA custom-component baked image contract", () => {
  it("matches components.json to HA_CUSTOM_COMPONENTS with zero runtime installs", async () => {
    const raw: unknown = await Bun.file(IMAGE_COMPONENTS_PATH).json();
    const manifest = z.array(BakedComponentSchema).parse(raw);
    expect(manifest).toEqual(
      HA_CUSTOM_COMPONENTS.map(({ repo, version, sha256, install }) => ({
        repo,
        version,
        sha256,
        install,
      })),
    );

    const init = createHaCustomComponentsInitContainer();
    expect(init.image).toBe(firstPartyImageRecipe("ha-custom-components"));
    expect(init.securityContext?.readOnlyRootFilesystem).toBe(true);
    expect(init.args).toBeUndefined();
  });
});

const shouldRun =
  Bun.env["CI"] === "true" ||
  Bun.env["HA_CUSTOM_COMPONENT_TARBALL_TEST"] === "1";

const describeFn = shouldRun ? describe : describe.skip;

async function applyPatchesDryRun(
  extractedDir: string,
  slug: string,
  patchFiles: string[],
): Promise<void> {
  for (const patchFile of patchFiles) {
    const patchPath = path.join(
      import.meta.dir,
      "../../../patches",
      slug,
      patchFile,
    );
    const proc = Bun.spawn(["patch", "-p1", "--dry-run", "-d", extractedDir], {
      stdin: Bun.file(patchPath),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      throw new Error(
        `[${slug}] patch ${patchFile} failed to apply (dry-run) against the pinned tarball:\n${stderr}`,
      );
    }
  }
}

describeFn("HA custom-component tarball integrity", () => {
  for (const spec of HA_CUSTOM_COMPONENTS) {
    it(`${spec.repo}: recorded SHA-256 (${spec.sha256ConstName}) matches the actual GitHub release tarball`, async () => {
      const bytes = await fetchGithubTagArchive(spec.repo, spec.version);
      const actual = createHash("sha256").update(bytes).digest("hex");

      expect(actual).toBe(spec.sha256);

      if (spec.install.kind !== "custom_components" || !spec.install.patches) {
        return;
      }

      const extractedDir = await mkdtemp(path.join(tmpdir(), "ha-component-"));
      try {
        const tarProc = Bun.spawn(
          ["tar", "-xz", "-C", extractedDir, "--strip-components=1"],
          { stdin: "pipe", stderr: "pipe", windowsHide: true },
        );
        await tarProc.stdin.write(bytes);
        await tarProc.stdin.end();
        const tarExit = await tarProc.exited;
        if (tarExit !== 0) {
          const stderr = await new Response(tarProc.stderr).text();
          throw new Error(
            `[${spec.repo}] Failed to extract tarball: ${stderr}`,
          );
        }

        await applyPatchesDryRun(
          extractedDir,
          spec.install.slug,
          spec.install.patches,
        );
      } finally {
        await rm(extractedDir, { recursive: true, force: true });
      }
    }, 120_000);
  }
});
