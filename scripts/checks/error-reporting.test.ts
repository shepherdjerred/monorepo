import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  checkErrorReporting,
  hostedFirstPartyServices,
  inventoryFindings,
} from "./error-reporting.ts";
import {
  discoverNonWorkspacePackageDirs,
  hasErrorReportingStartupCall,
  workloadFindings,
} from "./error-reporting/workloads.ts";

describe("error reporting inventory", () => {
  test("selects active hosted artifacts, excluding infrastructure plans", () => {
    expect(
      hostedFirstPartyServices({
        services: [
          {
            id: "notes",
            lifecycle: "active",
            components: [{ name: "image:notes", producer: "first-party" }],
          },
          {
            id: "tofu-dns",
            lifecycle: "active",
            components: [{ name: "archive:dns", producer: "first-party" }],
          },
          {
            id: "draft",
            lifecycle: "active",
            components: [{ name: "image:draft", producer: "first-party" }],
          },
          {
            id: "upstream",
            lifecycle: "active",
            components: [{ name: "image:upstream", producer: "acquisition" }],
          },
          {
            id: "consumer",
            lifecycle: "active",
            components: [{ name: "image:worker", producer: "reference" }],
          },
        ],
        environments: [
          { id: "notes/prod" },
          { id: "tofu-dns/prod" },
          { id: "upstream/prod" },
          { id: "consumer/prod" },
        ],
      }),
    ).toEqual(["notes", "consumer"]);
  });

  test("reports missing and stale declarations, unconfigured services, unknown projects and missing sources", () => {
    expect(
      inventoryFindings(
        ["notes", "gap", "bad", "unclassified"],
        {
          notes: {
            kind: "project",
            project: "notes",
            source: "packages/notes/src/notes.ts",
          },
          gap: { kind: "gap" },
          bad: {
            kind: "project",
            project: "absent",
            source: "packages/bad/src/missing.ts",
          },
          stale: { kind: "excluded", reason: "upstream" },
        },
        new Set(["notes"]),
        (source) => source === "packages/notes/src/notes.ts",
      ),
    ).toEqual({
      errors: [
        "bad: unknown Errors project absent",
        "bad: missing reporting source packages/bad/src/missing.ts",
        "unclassified: missing inventory declaration",
        "stale: stale inventory declaration",
      ],
      gaps: [
        "notes: other components not audited",
        "gap: reporting path not established",
        "bad: other components not audited",
      ],
    });
  });

  test("reports gaps per component without treating one configured path as complete coverage", () => {
    const result = inventoryFindings(
      ["example"],
      {
        example: {
          kind: "components",
          components: {
            server: {
              kind: "project",
              project: "example",
              source: "packages/example/src/index.ts",
            },
            browser: { kind: "gap" },
          },
        },
      },
      new Set(["example"]),
      () => true,
    );
    expect(result).toEqual({
      errors: [],
      gaps: ["example/browser: reporting path not established"],
    });
  });

  test("rejects path traversal and non-source manifests as reporting sources", () => {
    const result = inventoryFindings(
      ["traversal", "manifest"],
      {
        traversal: {
          kind: "project",
          project: "example",
          source: "packages/other/../secret.ts",
        },
        manifest: {
          kind: "project",
          project: "example",
          source: "packages/example/package.json",
        },
      },
      new Set(["example"]),
      () => true,
    );
    expect(result.errors).toEqual([
      "traversal: reporting source must be a source file within packages/",
      "manifest: reporting source must be a source file within packages/",
    ]);
  });
});

describe("error reporting Phase 4 coverage enforcement", () => {
  test("requires a real startup/init call rather than an import, comment, or unused class", () => {
    expect(
      hasErrorReportingStartupCall(
        'import { reportingServerOptions } from "@shepherdjerred/errors-config/server";\n// Sentry.init({ dsn });\n',
      ),
    ).toBe(false);
    expect(
      hasErrorReportingStartupCall(
        "public sealed class FirstPartyErrorsClient { }",
      ),
    ).toBe(false);

    for (const validCall of [
      "Sentry.init(reportingServerOptions({ dsn, environment, release }));",
      "initStaticBrowserErrors({ dsn, service, hostname, allowedHosts, production, release });",
      "initConsoleBrowserErrors({ service, hostname, production, release });",
      "createConsoleServer({ name, errorReporting });",
      "reportStaticErrors(config);",
      "reportingBrowserOptions({ dsn, environment, release });",
      "StormErrors.start(dsn, release);",
      "errors_rust::sdk::start_server_reporting(service);",
      "errorsgo.SendMessage(ctx, client, dsn, msg, env)",
      "var client = new FirstPartyErrorsClient(dsn);",
      "ErrorsEnvelopeClient.start(dsn: dsn)",
    ]) {
      expect(hasErrorReportingStartupCall(validCall)).toBe(true);
    }

    const result = inventoryFindings(
      ["import-only"],
      {
        "import-only": {
          kind: "components",
          components: {
            server: {
              kind: "project",
              project: "import-only",
              source: "packages/import-only/src/index.ts",
            },
          },
        },
      },
      new Set(["import-only"]),
      {
        sourceExists: () => true,
        readSource: () =>
          'import "@shepherdjerred/errors-config/server";\nexport const ok = true;\n',
      },
    );
    expect(result.errors).toEqual([
      "import-only/server: missing error-reporting startup/init call in packages/import-only/src/index.ts",
    ]);
  });

  test("blocks any new unverified entry and fails on stale shrinking-allowlist entries", () => {
    const result = inventoryFindings(
      ["example"],
      {
        example: {
          kind: "components",
          components: {
            "new-unverified": {
              kind: "unverified",
              reason: "Not wired yet",
            },
          },
        },
      },
      new Set(["example"]),
      {
        sourceExists: () => true,
        unverifiedAllowlist: [
          {
            id: "example/already-fixed",
            reason: "Previously unverified",
            owner: "errors-phase4",
            removalCondition: "Delete once verified",
          },
        ],
      },
    );
    expect(result.errors).toEqual([
      "example/new-unverified: unverified entry is not in UNVERIFIED_ERROR_REPORTING_ALLOWLIST (new unverified entries are forbidden)",
      "example/already-fixed: stale entry in UNVERIFIED_ERROR_REPORTING_ALLOWLIST (remove it now that it is verified or excluded)",
    ]);
  });

  test("fails when a CAPABILITY_MATRIX process or non-workspace package directory is unclassified", () => {
    const result = workloadFindings({
      matrix: [
        { workspace: "packages/covered-web", workloadClass: "hosted-web" },
        {
          workspace: "packages/child-worker",
          workloadClass: "hosted-worker",
          runsIn: "packages/covered-web",
        },
        { workspace: "packages/shared-lib", workloadClass: "library" },
        { workspace: "packages/new-cli", workloadClass: "native-app" },
      ],
      nonWorkspaceDirs: ["packages/new-rust-daemon"],
      hostedInventory: {
        "covered-web": {
          kind: "components",
          components: {
            server: {
              kind: "project",
              project: "covered-web",
              source: "packages/covered-web/src/index.ts",
            },
          },
        },
      },
      workloads: {
        "packages/stale-pkg": { kind: "excluded", reason: "No longer exists" },
      },
      projects: new Set(["covered-web"]),
      sourceExists: () => true,
      readSource: () => "initServerErrorReporting();",
    });

    expect(result.findings.errors).toEqual([
      "packages/new-cli: unclassified native-app workspace; report to Errors or classify in error-reporting-workloads.json",
      "packages/new-rust-daemon: unclassified non-workspace package directory; report to Errors or classify in error-reporting-workloads.json",
      "packages/stale-pkg: stale workload declaration in error-reporting-workloads.json",
    ]);
  });

  test("discoverNonWorkspacePackageDirs ignores ghost directories containing only build or install artifacts", async () => {
    const tempRoot = await mkdtemp(path.join(tmpdir(), "error-reporting-"));
    try {
      await mkdir(path.join(tempRoot, "packages/ghost/node_modules/pkg"), {
        recursive: true,
      });
      await mkdir(path.join(tempRoot, "packages/empty-ghost"), {
        recursive: true,
      });
      await mkdir(path.join(tempRoot, "packages/real-rust"), {
        recursive: true,
      });
      await Bun.write(
        path.join(tempRoot, "packages/real-rust/Cargo.toml"),
        "[package]\n",
      );

      expect(await discoverNonWorkspacePackageDirs(tempRoot, [])).toEqual([
        "packages/real-rust",
      ]);
    } finally {
      await rm(tempRoot, { force: true, recursive: true });
    }
  });

  test("classifies every currently registered hosted service and non-library/standalone package", async () => {
    const result = await checkErrorReporting();
    expect(result.count).toBeGreaterThan(30);
    expect(result.workloadCount).toBeGreaterThan(60);
    expect(result.verifiedSourcesCount).toBeGreaterThan(60);
    expect(result.errors).toEqual([]);
    // A declaration is not evidence of successful delivery. The standalone
    // check with --strict also exits nonzero for every known gap.
  });

  test("tracks temporal-workers workflow-task-failures as source-configured without claiming live verification", async () => {
    const result = await checkErrorReporting();
    expect(result.gaps).not.toContain(
      "temporal-workers/workflow-task-failures: reporting path not established",
    );
    expect(
      result.gaps.some((gap) =>
        gap.startsWith(
          "temporal-workers/workflow-task-failures-live: unverified",
        ),
      ),
    ).toBe(true);
  });
});
