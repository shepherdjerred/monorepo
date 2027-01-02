import { describe, expect, test } from "vitest";
import {
  isRecord,
  parseJsonc,
} from "../../../../packages/ops-model/src/images/image-selection-lockfile.ts";
import {
  OPTIONAL_PEER_ANCHOR_DIR,
  printLockfile,
  projectInstallInputs,
} from "./install-projection.ts";

// A bun.lock in Bun's exact layout: @demo/app depends on @demo/lib, which pins
// an older `left` (nested key); @demo/other owns the hoisted `left`, a patched
// and overridden `only-other`, and nothing else in the closure reaches it.
// `optional-thing` is an optional peer of the app's `react-ish` that only
// @demo/other installs, so the full lockfile links it for the app too.
const LOCKFILE = `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "root",
      "devDependencies": {
        "tool": "1.0.0",
      },
    },
    "packages/app": {
      "name": "@demo/app",
      "dependencies": {
        "@demo/lib": "workspace:*",
        "react-ish": "^1.0.0",
      },
    },
    "packages/lib": {
      "name": "@demo/lib",
      "dependencies": {
        "left": "^1.0.0",
        "patched": "2.0.0",
      },
    },
    "packages/other": {
      "name": "@demo/other",
      "version": "0.1.0",
      "dependencies": {
        "left": "^2.0.0",
        "only-other": "1.0.0",
        "optional-thing": "1.0.0",
      },
    },
  },
  "trustedDependencies": [
    "patched",
  ],
  "patchedDependencies": {
    "only-other@1.0.0": "patches/only-other@1.0.0.patch",
    "patched@2.0.0": "patches/patched@2.0.0.patch",
  },
  "overrides": {
    "deep": "1.0.0",
    "only-other": "1.0.0",
  },
  "packages": {
    "@demo/app": ["@demo/app@workspace:packages/app"],

    "@demo/lib": ["@demo/lib@workspace:packages/lib"],

    "@demo/other": ["@demo/other@workspace:packages/other"],

    "deep": ["deep@1.0.0", "", {}, "sha512-deep"],

    "left": ["left@2.0.0", "", { "dependencies": { "deep": "^1.0.0" } }, "sha512-left2"],

    "only-other": ["only-other@1.0.0", "", {}, "sha512-only1"],

    "optional-thing": ["optional-thing@1.0.0", "", { "os": [ "linux", "darwin", ], "cpu": "x64" }, "sha512-opt"],

    "patched": ["patched@2.0.0", "", {}, "sha512-patched"],

    "react-ish": ["react-ish@1.0.0", "", { "peerDependencies": { "deep": "^1.0.0", "optional-thing": "*" }, "optionalPeers": ["optional-thing"] }, "sha512-react"],

    "tool": ["tool@1.0.0", "", { "bin": { "tool": "bin.js" } }, "sha512-tool"],

    "@demo/lib/left": ["left@1.0.0", "", {}, "sha512-left1"],
  }
}
`;

const ROOT_MANIFEST = `${JSON.stringify(
  {
    name: "root",
    private: true,
    scripts: { postinstall: "echo linked", verify: "bun verify.ts" },
    devDependencies: { tool: "1.0.0" },
    workspaces: ["packages/app", "packages/lib", "packages/other"],
    overrides: { deep: "1.0.0", "only-other": "1.0.0" },
    trustedDependencies: ["patched"],
    patchedDependencies: {
      "only-other@1.0.0": "patches/only-other@1.0.0.patch",
      "patched@2.0.0": "patches/patched@2.0.0.patch",
    },
    packageManager: "bun@1.4.5",
  },
  null,
  2,
)}\n`;

const APP = ["packages/app", "packages/lib"];

function lockObject(text: string): Record<string, unknown> {
  const parsed = parseJsonc(text);
  if (!isRecord(parsed)) throw new Error("lockfile must be an object");
  return parsed;
}

function keys(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

describe("printLockfile", () => {
  test("reproduces Bun's lockfile layout byte for byte", () => {
    expect(printLockfile(lockObject(LOCKFILE))).toBe(LOCKFILE);
  });
});

const project = (lockfile = LOCKFILE, workspaceDirs = APP) =>
  projectInstallInputs({
    rootManifest: ROOT_MANIFEST,
    lockfile,
    workspaceManifests: new Map(workspaceDirs.map((dir) => [dir, "{}"])),
  });

describe("projectInstallInputs", () => {
  test("validates each workspace even when another has an install hook", () => {
    expect(() =>
      projectInstallInputs({
        rootManifest: ROOT_MANIFEST,
        lockfile: LOCKFILE,
        workspaceManifests: new Map([
          ["packages/app", '{"scripts":{"install":"bun run setup"}}'],
          ["packages/lib", '{"scripts":{"test":false}}'],
        ]),
      }),
    ).toThrow("packages/lib/package.json script test must be a string");
  });

  test("retains version-qualified overrides for packages in the closure", () => {
    const projection = projectInstallInputs({
      rootManifest: ROOT_MANIFEST.replace('"deep":', '"deep@^1.0.0":'),
      lockfile: LOCKFILE.replace(
        '"deep": "1.0.0",',
        '"deep@^1.0.0": { ".": "1.0.0" },',
      ),
      workspaceManifests: new Map(APP.map((dir) => [dir, "{}"])),
    });
    expect(lockObject(projection.lockfile)["overrides"]).toEqual({
      "deep@^1.0.0": { ".": "1.0.0" },
    });
    expect(lockObject(projection.manifest)["overrides"]).toEqual({
      "deep@^1.0.0": "1.0.0",
    });
  });

  test("keeps only the closure's workspaces, packages, overrides and patches", () => {
    const projection = project();
    const lock = lockObject(projection.lockfile);
    expect(keys(lock["workspaces"])).toEqual([
      "",
      "packages/app",
      "packages/lib",
      OPTIONAL_PEER_ANCHOR_DIR,
    ]);
    // Root tooling is never linked by a filtered install.
    expect(isRecord(lock["workspaces"]) && lock["workspaces"][""]).toEqual({
      name: "root",
    });
    // The other workspace's hoisted `left` and its exclusive package drop
    // out; the nested `left` the closure uses and the optional peer stay,
    // with the anchor workspace that keeps Bun from pruning the peer.
    expect(keys(lock["packages"])).toEqual([
      "@demo/app",
      "@demo/lib",
      "deep",
      "optional-thing",
      "patched",
      "projection-optional-peers",
      "react-ish",
      "@demo/lib/left",
    ]);
    expect(lock["overrides"]).toEqual({ deep: "1.0.0" });
    expect(lock["patchedDependencies"]).toEqual({
      "patched@2.0.0": "patches/patched@2.0.0.patch",
    });
    expect(lock["trustedDependencies"]).toEqual(["patched"]);
    expect(projection.patches).toEqual(["patches/patched@2.0.0.patch"]);
    expect(JSON.parse(projection.manifest)).toEqual({
      name: "root",
      private: true,
      scripts: { postinstall: "echo linked", verify: "bun verify.ts" },
      workspaces: [...APP, OPTIONAL_PEER_ANCHOR_DIR],
      overrides: { deep: "1.0.0" },
      trustedDependencies: ["patched"],
      patchedDependencies: {
        "patched@2.0.0": "patches/patched@2.0.0.patch",
      },
      packageManager: "bun@1.4.5",
    });
  });

  test("is byte-deterministic", () => {
    expect(project()).toEqual(project());
    expect(project().lockfile).toBe(
      printLockfile(lockObject(project().lockfile)),
    );
  });

  test("a dependency change outside the closure leaves the projection unchanged", () => {
    // @demo/other bumps its exclusive dependency and adds a new one.
    const changed = LOCKFILE.replace(
      `"only-other": "1.0.0",\n        "optional-thing"`,
      `"fresh": "3.0.0",\n        "only-other": "1.1.0",\n        "optional-thing"`,
    ).replace(
      `"only-other": ["only-other@1.0.0", "", {}, "sha512-only1"],`,
      `"fresh": ["fresh@3.0.0", "", {}, "sha512-fresh"],\n\n    "only-other": ["only-other@1.1.0", "", {}, "sha512-only2"],`,
    );
    expect(changed).not.toBe(LOCKFILE);
    expect(project(changed)).toEqual(project());
    expect(project(changed, ["packages/other"])).not.toEqual(
      project(LOCKFILE, ["packages/other"]),
    );
  });

  test("anchors each package reached only through an optional peer", () => {
    const projection = project();
    expect(projection.anchorManifest).toBeDefined();
    expect(JSON.parse(projection.anchorManifest ?? "")).toEqual({
      name: OPTIONAL_PEER_ANCHOR_DIR,
      private: true,
      dependencies: { "optional-thing": "1.0.0" },
    });
    const lock = lockObject(projection.lockfile);
    const workspaces = isRecord(lock["workspaces"]) ? lock["workspaces"] : {};
    expect(workspaces[OPTIONAL_PEER_ANCHOR_DIR]).toEqual({
      name: OPTIONAL_PEER_ANCHOR_DIR,
      dependencies: { "optional-thing": "1.0.0" },
    });
    // A closure with no optional peer gets no anchor.
    const lib = project(LOCKFILE, ["packages/lib"]);
    expect(lib.anchorManifest).toBeUndefined();
    expect(keys(lockObject(lib.lockfile)["workspaces"])).toEqual([
      "",
      "packages/lib",
    ]);
  });

  test("follows a bun.lock version bump without any hand-kept list", () => {
    const bumped = LOCKFILE.replace(
      `"optional-thing": "1.0.0",\n      },`,
      `"optional-thing": "1.1.0",\n      },`,
    ).replace(`"optional-thing@1.0.0"`, `"optional-thing@1.1.0"`);
    expect(bumped).not.toBe(LOCKFILE);
    expect(JSON.parse(project(bumped).anchorManifest ?? "")).toMatchObject({
      dependencies: { "optional-thing": "1.1.0" },
    });
  });

  test("anchors an aliased optional peer by its registry id", () => {
    const aliased = LOCKFILE.replace(
      `"optional-thing": ["optional-thing@1.0.0"`,
      `"optional-thing": ["real-thing@1.0.0"`,
    );
    expect(JSON.parse(project(aliased).anchorManifest ?? "")).toMatchObject({
      dependencies: { "optional-thing": "npm:real-thing@1.0.0" },
    });
  });

  test("fails loudly when an optional peer resolves only to a nested key", () => {
    // Move the peer under another package's nested key: no top-level version
    // exists for the anchor to pin.
    const nested = LOCKFILE.replace(
      `"optional-thing": ["optional-thing@1.0.0", "", { "os": [ "linux", "darwin", ], "cpu": "x64" }, "sha512-opt"],\n\n    `,
      "",
    ).replace(
      `"@demo/lib/left": ["left@1.0.0", "", {}, "sha512-left1"],`,
      `"@demo/lib/left": ["left@1.0.0", "", {}, "sha512-left1"],\n\n    "react-ish/optional-thing": ["optional-thing@1.0.0", "", {}, "sha512-opt"],`,
    );
    expect(nested).not.toBe(LOCKFILE);
    expect(() => project(nested)).toThrow(
      "optional peers resolve only to nested lockfile keys: react-ish/optional-thing",
    );
  });

  test("fails loudly on an unknown lockfile shape or workspace", () => {
    expect(() =>
      project(
        LOCKFILE.replace(
          `"configVersion": 1,`,
          `"configVersion": 1,\n  "future": {},`,
        ),
      ),
    ).toThrow("unknown lockfile key: future");
    expect(() => project(LOCKFILE, ["packages/missing"])).toThrow(
      "not an installable lockfile workspace: packages/missing",
    );
    expect(() => project(LOCKFILE, [""])).toThrow(
      "not an installable lockfile workspace: ",
    );
  });
});
