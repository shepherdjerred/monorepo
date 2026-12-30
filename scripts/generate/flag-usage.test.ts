import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { managedFlagInventory } from "../../packages/feature-flags/src/managed-flag-inventory.ts";
import {
  describeFlagUsageDrift,
  evaluateUnreferencedRatchet,
} from "../checks/check-flag-usage.ts";
import { applyHermeticGitEnv, createTempGitRepo } from "../lib/test-git.ts";
import {
  extractJavaHits,
  extractRustHits,
  extractTypeScriptHits,
  isScannedPath,
} from "./flag-usage-extract.ts";
import {
  buildFlagUsageIndex,
  collectFlagUsageIndex,
  type FlagUsageIndex,
  loadScopes,
  scopeErrors,
} from "./flag-usage.ts";

const KEYS = new Set([
  "demo-enabled",
  "demo-limit",
  "player-card-enabled",
  "debug",
]);

function hits(source: string, file = "packages/demo/src/x.ts") {
  return extractTypeScriptHits(source, file, KEYS);
}

describe("extractTypeScriptHits", () => {
  test("counts call arguments in any position, through wrappers", () => {
    expect(
      hits(`
        isEnabled("demo-enabled");
        numberValue(client, "demo-limit" as const);
        new Gate(("demo-enabled"));
      `),
    ).toEqual([
      { key: "demo-enabled", kind: "call-argument" },
      { key: "demo-limit", kind: "call-argument" },
      { key: "demo-enabled", kind: "call-argument" },
    ]);
  });

  test("counts array elements and named constants", () => {
    expect(
      hits(`
        export const KEYS = ["demo-enabled", "demo-limit"] as const;
        const FLAG: FlagKey = "demo-limit";
        class Gate { static readonly key = "demo-enabled"; }
      `),
    ).toEqual([
      { key: "demo-enabled", kind: "array-element" },
      { key: "demo-limit", kind: "array-element" },
      { key: "demo-limit", kind: "constant" },
      { key: "demo-enabled", kind: "constant" },
    ]);
  });

  test("counts a key held as an object property value", () => {
    expect(
      hits(`
        export const FLAG_KEYS = {
          enabled: "demo-enabled",
          limit: "demo-limit",
        } as const;
      `),
    ).toEqual([
      { key: "demo-enabled", kind: "constant" },
      { key: "demo-limit", kind: "constant" },
    ]);
  });

  test("counts an explicit names.flag and not the derived name beside it", () => {
    expect(
      hits(`
        defineConfig({
          playerCardEnabled: {
            schema: flagValueSchema("demo-limit"),
            sources: ["flag", "default"],
            names: { flag: "demo-limit", env: "DEMO_LIMIT" },
          },
        });
      `),
    ).toEqual([
      { key: "demo-limit", kind: "call-argument" },
      { key: "demo-limit", kind: "config-flag-name" },
    ]);
  });

  test("derives the flag key of a flag-sourced definition", () => {
    expect(
      hits(`
        const DEFINITION = {
          playerCardEnabled: {
            sources: ["flag", "env", "default"],
            names: { env: "PLAYER_CARD_ENABLED" },
          },
          demoEnabled: { sources: ["env", "default"] },
          "demo-limit": { sources: ["flag"], names: SHARED_NAMES },
        };
      `),
    ).toEqual([{ key: "player-card-enabled", kind: "config-derived" }]);
  });

  test("ignores literal types, satisfies types and type arguments", () => {
    expect(
      hits(`
        type Key = "demo-enabled" | "demo-limit";
        const table = {} satisfies Record<"demo-enabled", boolean>;
        read<"demo-limit">(table);
        function gate(key: "debug" = fallback): void {}
      `),
    ).toEqual([]);
  });

  test("ignores other literal positions", () => {
    expect(
      hits(`
        const level = env.LEVEL ?? "debug";
        if (mode === "demo-enabled") {}
        const map = { "demo-limit": 1 };
        log.info(\`demo-\${"x"}\`);
      `),
    ).toEqual([]);
  });

  test("parses TSX", () => {
    expect(
      hits(
        `export const View = () => <Gate flag={useFlag("demo-enabled")} />;`,
        "packages/demo/src/view.tsx",
      ),
    ).toEqual([{ key: "demo-enabled", kind: "call-argument" }]);
  });
});

describe("extractJavaHits", () => {
  test("counts string literals and skips comments, chars and text blocks", () => {
    const source = String.raw`
      /** The {@code demo-enabled} flag, "demo-enabled" in prose. */
      class Gate {
        // "demo-limit"
        static final String KEY = "demo-enabled";
        static final char QUOTE = '"';
        static final String BLOCK = """
            "demo-limit"
            """;
        boolean on() { return flags.evaluate("demo-limit", false); }
        String escaped() { return "say \"demo-enabled\""; }
      }
    `;
    expect(extractJavaHits(source, KEYS)).toEqual([
      { key: "demo-enabled", kind: "java" },
      { key: "demo-limit", kind: "java" },
    ]);
  });
});

describe("extractRustHits", () => {
  test("counts string literals and skips comments, chars, lifetimes and tests", () => {
    const source = String.raw`
//! The "demo-enabled" flag.
/* outer /* "demo-enabled" */ "demo-enabled" */
pub const KEY: &str = "demo-enabled";
const RAW: &str = r#"demo-limit"#;
const QUOTES: [char; 4] = ['"', '\'', '\\', '\u{22}'];
fn read<'a>(key: &'a str) -> String { format!("say \"demo-enabled\" {key}") }
fn limit() -> bool { evaluate("demo-limit") }

#[cfg(test)]
mod tests {
    const KEY: &str = "demo-enabled";
}
`;
    expect(extractRustHits(source, KEYS)).toEqual([
      { key: "demo-enabled", kind: "rust" },
      { key: "demo-limit", kind: "rust" },
      { key: "demo-limit", kind: "rust" },
    ]);
  });

  test("reads past a test module kept in another file", () => {
    const source = `#[cfg(test)]\nmod tests;\nconst KEY: &str = "demo-enabled";\n`;
    expect(extractRustHits(source, KEYS)).toEqual([
      { key: "demo-enabled", kind: "rust" },
    ]);
  });
});

describe("isScannedPath", () => {
  test.each([
    "packages/demo/src/config.ts",
    "packages/demo/src/view.tsx",
    "packages/the-storm/plugin/modules/rwf/src/main/java/Gate.java",
    "packages/demo/src/gate.rs",
  ])("scans %s", (file) => {
    expect(isScannedPath(file)).toBe(true);
  });

  test.each([
    "packages/demo/src/config.test.ts",
    "packages/demo/src/config.spec.tsx",
    "packages/demo/src/config.test-support.ts",
    "packages/demo/src/__tests__/config.ts",
    "packages/demo/test/config.ts",
    "packages/demo/tests/e2e/config.ts",
    "packages/demo/src/testing/fixtures.ts",
    "packages/demo/src/keys.generated.ts",
    "packages/demo/src/generated/keys.ts",
    "packages/demo/dist/config.ts",
    "packages/demo/node_modules/x/index.ts",
    "packages/demo/src/types.d.ts",
    "packages/demo/src/config.js",
    "packages/the-storm/plugin/modules/rwf/src/test/java/GateTest.java",
    "packages/other/src/main/java/Gate.java",
    "packages/demo/tests/gate_test.rs",
  ])("skips %s", (file) => {
    expect(isScannedPath(file)).toBe(false);
  });
});

describe("buildFlagUsageIndex", () => {
  const flags = [
    { key: "demo-enabled", namespace: "demo" },
    { key: "debug", namespace: "demo" },
    { key: "demo-limit", namespace: "other" },
  ];
  const scopes = { demo: ["packages/demo"], other: ["packages/other"] };

  test("counts only in-scope, non-test files and lists the rest as unreferenced", () => {
    const index = buildFlagUsageIndex(flags, scopes, [
      {
        file: "packages/demo/src/b.ts",
        package: "@demo/app",
        text: `isEnabled("demo-enabled"); isEnabled("demo-enabled");`,
      },
      {
        file: "packages/demo/src/a.ts",
        package: "@demo/app",
        text: `export const KEYS = ["demo-enabled"]; read("demo-limit");`,
      },
      {
        file: "packages/demo/src/a.test.ts",
        package: "@demo/app",
        text: `isEnabled("debug");`,
      },
      {
        file: "packages/unrelated/src/log.ts",
        package: "@demo/unrelated",
        text: `setLevel("debug");`,
      },
    ]);
    expect(index).toEqual({
      version: 1,
      flags: {
        "demo-enabled": [
          {
            package: "@demo/app",
            file: "packages/demo/src/a.ts",
            kind: "array-element",
            count: 1,
          },
          {
            package: "@demo/app",
            file: "packages/demo/src/b.ts",
            kind: "call-argument",
            count: 2,
          },
        ],
      },
      unreferenced: ["debug", "demo-limit"],
    } satisfies FlagUsageIndex);
  });

  test("fails loudly when a flag's namespace has no scope", () => {
    expect(() =>
      buildFlagUsageIndex(flags, { demo: ["packages/demo"] }, []),
    ).toThrow(/namespace "other" has no entry/u);
  });
});

describe("scopes", () => {
  test("reports missing and unknown namespaces", () => {
    expect(
      scopeErrors(["demo", "other"], {
        demo: ["packages/demo"],
        stale: ["packages/stale"],
      }),
    ).toEqual([
      'inventory namespace "other" has no entry in scripts/generate/flag-usage-scopes.json',
      'scripts/generate/flag-usage-scopes.json scopes "stale", which is not an inventory namespace',
    ]);
  });

  test("the committed scope map parses", () => {
    expect(Object.keys(loadScopes()).length).toBeGreaterThan(0);
  });
});

describe("describeFlagUsageDrift", () => {
  test("names added and removed read sites", () => {
    const entry = {
      package: "@demo/app",
      file: "packages/demo/src/a.ts",
      kind: "call-argument" as const,
      count: 1,
    };
    expect(
      describeFlagUsageDrift(
        { version: 1, flags: { "demo-enabled": [entry] }, unreferenced: [] },
        {
          version: 1,
          flags: { "demo-enabled": [{ ...entry, count: 2 }] },
          unreferenced: ["demo-limit"],
        },
      ),
    ).toEqual([
      "+ demo-enabled: packages/demo/src/a.ts (call-argument x2)",
      "- demo-enabled: packages/demo/src/a.ts (call-argument x1)",
      "+ unreferenced: demo-limit",
    ]);
  });
});

describe("evaluateUnreferencedRatchet", () => {
  test("passes when observed matches baseline", () => {
    expect(
      evaluateUnreferencedRatchet(["flag-a", "flag-b"], ["flag-b", "flag-a"]),
    ).toEqual({ added: [], stale: [] });
  });

  test("reports newly introduced unreferenced flags", () => {
    expect(
      evaluateUnreferencedRatchet(["flag-a", "flag-new"], ["flag-a"]),
    ).toEqual({ added: ["flag-new"], stale: [] });
  });

  test("reports stale baseline entries that are no longer unreferenced", () => {
    expect(
      evaluateUnreferencedRatchet(["flag-a"], ["flag-a", "flag-wired"]),
    ).toEqual({ added: [], stale: ["flag-wired"] });
  });
});

describe("collectFlagUsageIndex", () => {
  test("tolerates tracked files deleted in the worktree", async () => {
    const repo = await createTempGitRepo("flag-usage-enoent-");
    const restoreEnv = applyHermeticGitEnv(repo.directory);
    try {
      const scopes = loadScopes();
      for (const scopeRoot of Object.values(scopes).flat()) {
        await mkdir(path.join(repo.directory, scopeRoot), { recursive: true });
      }
      const sampleFlag = managedFlagInventory.flags[0];
      expect(sampleFlag).toBeDefined();
      if (sampleFlag === undefined) return;
      const scopeRoot = scopes[sampleFlag.namespace]?.[0];
      expect(scopeRoot).toBeDefined();
      if (scopeRoot === undefined) return;

      await Bun.write(
        path.join(repo.directory, scopeRoot, "package.json"),
        JSON.stringify({ name: "@test/flag-scope" }),
      );
      await mkdir(path.join(repo.directory, scopeRoot, "src"), {
        recursive: true,
      });
      await Bun.write(
        path.join(repo.directory, scopeRoot, "src/present.ts"),
        `isEnabled("${sampleFlag.key}");\n`,
      );
      await Bun.write(
        path.join(repo.directory, scopeRoot, "src/deleted.ts"),
        `isEnabled("${sampleFlag.key}");\n`,
      );
      await repo.git(["add", "."]);
      await rm(path.join(repo.directory, scopeRoot, "src/deleted.ts"));

      const index = await collectFlagUsageIndex(repo.directory);
      expect(index.flags[sampleFlag.key]).toEqual([
        {
          package: "@test/flag-scope",
          file: `${scopeRoot}/src/present.ts`,
          kind: "call-argument",
          count: 1,
        },
      ]);
    } finally {
      restoreEnv();
      await repo.cleanup();
    }
  });
});
