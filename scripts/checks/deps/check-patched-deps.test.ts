import { describe, expect, test } from "vitest";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import {
  collectErrors,
  knownFixedVersions,
  packagesSection,
  resolvedVersionsByName,
} from "./check-patched-deps.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url)).replace(
  /[\\/]+$/u,
  "",
);

describe("packagesSection", () => {
  test("excludes the patchedDependencies echo", () => {
    const lock = `{
  "lockfileVersion": 1,
  "patchedDependencies": {
    "stale@1.0.0": "patches/stale@1.0.0.patch",
  },
  "packages": {
    "fresh": ["fresh@2.0.0", "", {}, "sha512-x"],
  },
}`;
    const section = packagesSection(lock);
    expect(section).toContain("fresh@2.0.0");
    expect(section).not.toContain("stale@1.0.0");
  });

  test("brace-matching survives braces inside strings", () => {
    const lock = `{
  "packages": {
    "weird": ["weird@1.0.0", "", { "bin": "{oops}" }, "sha512-y"],
  },
  "patchedDependencies": { "weird@9.9.9": "patches/x.patch" },
}`;
    expect(packagesSection(lock)).not.toContain("9.9.9");
  });
});

describe("resolvedVersionsByName", () => {
  test("collects registry versions and skips workspace members", () => {
    const lock = `{
  "packages": {
    "a": ["a@1.0.0", "", {}, "sha512-a"],
    "x/a": ["a@2.0.0", "", {}, "sha512-a2"],
    "pkg": ["pkg@workspace:packages/pkg"],
  },
}`;
    const byName = resolvedVersionsByName(lock);
    expect([...(byName.get("a") ?? [])].sort()).toEqual(["1.0.0", "2.0.0"]);
    expect(byName.has("pkg")).toBe(false);
  });
});

describe("collectErrors against the real repo", () => {
  // THE regression this check exists for: a patch keyed to a version nothing
  // resolves must be reported even though bun.lock echoes the key verbatim
  // in its own patchedDependencies section.
  test("a stale key is reported despite the lockfile echo", async () => {
    const dir = `${tmpdir()}/check-patched-deps-test-${String(process.pid)}`;
    const real = await Bun.file(`${REPO_ROOT}/package.json`).json();
    const manifest: unknown = real;
    if (typeof manifest !== "object" || manifest === null) {
      throw new Error("unreachable");
    }
    const patched = {
      "twisted@0.0.1-never": "patches/twisted@0.0.1-never.patch",
    };
    const doctored = {
      ...manifest,
      overrides: {},
      patchedDependencies: patched,
    };
    // The doctored lock echoes the stale key exactly like bun does.
    const lock = `{
  "patchedDependencies": {
    "twisted@0.0.1-never": "patches/twisted@0.0.1-never.patch",
  },
  "packages": {
    "twisted": ["twisted@1.82.0", "", {}, "sha512-t"],
  },
}`;
    await Bun.write(`${dir}/package.json`, JSON.stringify(doctored));
    await Bun.write(`${dir}/bun.lock`, lock);
    await Bun.write(`${dir}/patches/.keep`, "");
    await Bun.write(`${dir}/packages/.keep`, "");
    try {
      const errors = await collectErrors(dir);
      expect(
        errors.some((e) => e.includes("matches NO resolved package")),
      ).toBe(true);
      expect(errors.some((e) => e.includes("also resolves"))).toBe(true);
    } finally {
      await Bun.$`rm -rf ${dir}`.quiet();
    }
  });

  test("ignores generated trees while checking authored package patches", async () => {
    const dir = `${tmpdir()}/check-patched-deps-generated-${String(process.pid)}`;
    const manifest = { patchedDependencies: {} };
    const lock = '{ "packages": {} }';
    await Bun.write(`${dir}/package.json`, JSON.stringify(manifest));
    await Bun.write(`${dir}/bun.lock`, lock);
    await Bun.write(
      `${dir}/packages/demo/dist/patches/generated@1.0.0.patch`,
      "",
    );
    // Rust build output: cargo temp archives under target/ must never trip
    // the orphan check, even for bun-style filenames.
    await Bun.write(
      `${dir}/packages/demo/target/release/deps/vanishing@1.0.0.patch`,
      "",
    );
    await Bun.write(`${dir}/packages/demo/patches/dead@1.0.0.patch`, "");

    try {
      expect(await collectErrors(dir)).toEqual([
        "packages/demo/patches/dead@1.0.0.patch is a bun-style dependency patch outside the root patches/ dir — bun never applies it (patchedDependencies is root-only); delete it or move the fix to the root manifest.",
      ]);
    } finally {
      await Bun.$`rm -rf ${dir}`.quiet();
    }
  });

  test("requires an explicit known-fixed version for unpatched resolutions", async () => {
    const dir = `${tmpdir()}/check-patched-deps-fixed-${String(process.pid)}`;
    const manifest = {
      patchedDependencies: {
        "markdown-it@10.0.0": "patches/markdown-it@10.0.0.patch",
      },
    };
    const lock = `{
  "packages": {
    "markdown-it": ["markdown-it@10.0.0", "", {}, "sha512-a"],
    "other/markdown-it": ["markdown-it@15.3.0", "", {}, "sha512-b"],
  },
}`;
    await Bun.write(`${dir}/package.json`, JSON.stringify(manifest));
    await Bun.write(`${dir}/bun.lock`, lock);
    await Bun.write(
      `${dir}/patches/markdown-it@10.0.0.patch`,
      "--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-brokenImport\n+fixedImport\n",
    );
    await Bun.write(`${dir}/packages/.keep`, "");

    try {
      expect(await collectErrors(dir)).toEqual([]);
    } finally {
      await Bun.$`rm -rf ${dir}`.quiet();
    }
  });

  // Every known-fixed markdown-it release must link URLs with the
  // overridden linkify-it 6 without the patch. Each version is imported from
  // its own isolated-store directory so the contract covers the exact
  // release that the allowlist exempts, not only the one a workspace links.
  test.each([...(knownFixedVersions.get("markdown-it") ?? [])])(
    "markdown-it %s links URLs with linkify-it 6",
    (version) => {
      const store = `${REPO_ROOT}/node_modules/.bun`;
      const entry = [
        ...new Bun.Glob(`markdown-it@${version}*`).scanSync({
          cwd: store,
          onlyFiles: false,
        }),
      ].find(
        (name) =>
          name === `markdown-it@${version}` ||
          name.startsWith(`markdown-it@${version}+`),
      );
      expect(entry).toBeDefined();
      const moduleDir = `${store}/${entry ?? ""}/node_modules/markdown-it`;
      const result = Bun.spawnSync(
        [
          "bun",
          "--no-install",
          "-e",
          `const { default: MarkdownIt } = await import(${JSON.stringify(moduleDir)}); console.log(new MarkdownIt({ linkify: true }).render("https://example.com"));`,
        ],
        { cwd: REPO_ROOT, windowsHide: true },
      );
      expect(result.exitCode).toBe(0);
      expect(new TextDecoder().decode(result.stdout)).toContain(
        '<a href="https://example.com">https://example.com</a>',
      );
    },
  );

  test("the live repo passes", async () => {
    expect(await collectErrors(REPO_ROOT)).toEqual([]);
  });
});

async function runOverrideFixture(
  suffix: string,
  overrides: Record<string, string>,
  governance: Record<string, unknown>,
): Promise<string[]> {
  const dir = `${tmpdir()}/check-patched-deps-${suffix}-${String(process.pid)}`;
  await Bun.write(
    `${dir}/package.json`,
    JSON.stringify({ patchedDependencies: {}, overrides }),
  );
  await Bun.write(`${dir}/bun.lock`, '{ "packages": {} }');
  await Bun.write(
    `${dir}/config/dep-overrides.json`,
    JSON.stringify({ overrides: governance }),
  );
  await Bun.write(`${dir}/packages/.keep`, "");
  try {
    return await collectErrors(dir);
  } finally {
    await Bun.$`rm -rf ${dir}`.quiet();
  }
}

describe("root overrides governance", () => {
  test("fails when a root override is undocumented", async () => {
    const errors = await runOverrideFixture(
      "undoc-override",
      { "example-pkg": "1.2.3" },
      {},
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('root override "example-pkg"');
    expect(errors[0]).toContain("is undocumented");
  });

  test("fails when an override governance entry is missing required fields", async () => {
    const errors = await runOverrideFixture(
      "incomplete-override",
      { "example-pkg": "1.2.3" },
      {
        "example-pkg": {
          reason: "Fixes CVE-2026-0001",
          ownerOrIssue: "   ",
          removalCondition: "",
        },
      },
    );
    expect(errors).toHaveLength(2);
    expect(errors.some((e) => e.includes(".ownerOrIssue"))).toBe(true);
    expect(errors.some((e) => e.includes(".removalCondition"))).toBe(true);
  });

  test("fails when a governance entry is stale for a removed root override", async () => {
    const errors = await runOverrideFixture(
      "stale-override",
      {},
      {
        "removed-pkg": {
          reason: "Historical CVE fix",
          ownerOrIssue: "PR #123",
          removalCondition: "Upstream fixed",
        },
      },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('stale override entry "removed-pkg"');
  });
});
