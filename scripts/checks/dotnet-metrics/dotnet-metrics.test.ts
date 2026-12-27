import { describe, expect, it } from "vitest";
import { dotnetMetrics } from "./index.ts";

const {
  compareBaselinesAgainstMergeBase,
  evaluateSarifDocuments,
  parseBaseline,
  serializeBaseline,
} = dotnetMetrics;

const REPO_ROOT = "/repo";

function sarifDoc(results: readonly Record<string, unknown>[]): unknown {
  return {
    version: "2.1.0",
    runs: [{ results }],
  };
}

function metricResult(options: {
  readonly ruleId: string;
  readonly uri: string;
  readonly text: string;
  readonly level?: string;
  readonly suppressions?: readonly Record<string, unknown>[];
}): Record<string, unknown> {
  return {
    ruleId: options.ruleId,
    level: options.level ?? "warning",
    message: { text: options.text },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: options.uri },
        },
      },
    ],
    ...(options.suppressions === undefined
      ? {}
      : { suppressions: options.suppressions }),
  };
}

describe("dotnet-metrics ratchet", () => {
  it("passes when findings match the baseline and only allowlisted MSTest suppressions appear", () => {
    const baseline = parseBaseline({
      schemaVersion: 1,
      metrics: {
        "CA1502|packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs|ApplyCommandToEntities": 95,
        "CA1505|packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs|ApplyCommandToEntities": 18,
        "CA1506|packages/tasknotes-windows/src/TaskNotes.Windows.Host/Entities/FacetSyncStore.Entities.cs|FacetSyncStore": 132,
      },
    });
    const doc = sarifDoc([
      metricResult({
        ruleId: "CA1502",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a cyclomatic complexity of '95'. Rewrite or refactor the code to decrease its complexity below '21'.",
      }),
      metricResult({
        ruleId: "CA1505",
        uri: "file:///other-machine/workspace/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a maintainability index of '18'. Rewrite or refactor the code to increase its maintainability index (MI) above '19'.",
      }),
      metricResult({
        ruleId: "CA1506",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/Entities/FacetSyncStore.Entities.cs",
        text: "'FacetSyncStore' is coupled with '132' different types from '14' different namespaces. Rewrite or refactor the code to decrease its class coupling below '61'.",
      }),
      metricResult({
        ruleId: "VSTHRD200",
        uri: "file:///repo/packages/tasknotes-windows/tests/TaskNotes.Windows.Tests/SampleTests.cs",
        text: "Use Async suffix",
        suppressions: [
          {
            kind: "inSource",
            properties: {
              suppressionType:
                "DiagnosticSuppressor { Suppression Id: MSTEST0027, Suppression Justification: Asynchronous test methods do not require the 'Async' suffix }",
            },
          },
        ],
      }),
      metricResult({
        ruleId: "MSTEST0049",
        level: "note",
        uri: "file:///repo/packages/tasknotes-windows/tests/TaskNotes.Windows.Tests/SampleTests.cs",
        text: "Use CancellationToken",
      }),
    ]);

    const result = evaluateSarifDocuments([doc], baseline, REPO_ROOT);
    expect(result.failures).toEqual([]);
    expect(result.measured.size).toBe(3);
    expect(result.allowlistedSuppressions).toBe(1);
  });

  it("fails on a new finding not in the baseline", () => {
    const baseline = parseBaseline({ schemaVersion: 1, metrics: {} });
    const doc = sarifDoc([
      metricResult({
        ruleId: "CA1502",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/NewFile.cs",
        text: "'NewComplexMethod' has a cyclomatic complexity of '24'. Rewrite or refactor the code to decrease its complexity below '21'.",
      }),
    ]);

    const result = evaluateSarifDocuments([doc], baseline, REPO_ROOT);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("New .NET metric finding");
    expect(result.failures[0]).toContain(
      "CA1502|packages/tasknotes-windows/src/TaskNotes.Windows.Host/NewFile.cs|NewComplexMethod",
    );
  });

  it("fails when CA1502/CA1506 rises or CA1505 drops", () => {
    const baseline = parseBaseline({
      schemaVersion: 1,
      metrics: {
        "CA1502|packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs|ApplyCommandToEntities": 95,
        "CA1505|packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs|ApplyCommandToEntities": 18,
      },
    });
    const doc = sarifDoc([
      metricResult({
        ruleId: "CA1502",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a cyclomatic complexity of '96'. Rewrite or refactor the code to decrease its complexity below '21'.",
      }),
      metricResult({
        ruleId: "CA1505",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a maintainability index of '17'. Rewrite or refactor the code to increase its maintainability index (MI) above '19'.",
      }),
    ]);

    const result = evaluateSarifDocuments([doc], baseline, REPO_ROOT);
    expect(result.failures).toHaveLength(2);
    expect(result.failures[0]).toContain("Regression on CA1502");
    expect(result.failures[1]).toContain("Regression on CA1505");
  });

  it("fails when a metric improves or disappears without tightening the baseline", () => {
    const baseline = parseBaseline({
      schemaVersion: 1,
      metrics: {
        "CA1502|packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs|ApplyCommandToEntities": 95,
        "CA1505|packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs|ApplyCommandToEntities": 18,
        "CA1506|packages/tasknotes-windows/src/TaskNotes.Windows.Host/OldType.cs|OldType": 65,
      },
    });
    const doc = sarifDoc([
      metricResult({
        ruleId: "CA1502",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a cyclomatic complexity of '90'. Rewrite or refactor the code to decrease its complexity below '21'.",
      }),
      metricResult({
        ruleId: "CA1505",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a maintainability index of '19'. Rewrite or refactor the code to increase its maintainability index (MI) above '19'.",
      }),
    ]);

    const result = evaluateSarifDocuments([doc], baseline, REPO_ROOT);
    expect(result.failures).toHaveLength(3);
    expect(result.failures[0]).toContain("Improvement on CA1502");
    expect(result.failures[1]).toContain("Improvement on CA1505");
    expect(result.failures[2]).toContain("no longer reported");
  });

  it("fails on any non-allowlisted SARIF suppression", () => {
    const baseline = parseBaseline({ schemaVersion: 1, metrics: {} });
    const doc = sarifDoc([
      metricResult({
        ruleId: "CA1502",
        uri: "file:///repo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a cyclomatic complexity of '95'.",
        suppressions: [{ kind: "inSource", justification: "pragma" }],
      }),
    ]);

    const result = evaluateSarifDocuments([doc], baseline, REPO_ROOT);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("Disallowed SARIF suppression");
  });

  it("fails when a baseline loosens or adds entries relative to merge base", () => {
    const previous = parseBaseline({
      schemaVersion: 1,
      metrics: {
        "CA1502|packages/tasknotes-windows/src/TaskNotes.Windows.Host/A.cs|Foo": 30,
        "CA1505|packages/tasknotes-windows/src/TaskNotes.Windows.Host/A.cs|Foo": 18,
      },
    });
    const current = parseBaseline({
      schemaVersion: 1,
      metrics: {
        "CA1502|packages/tasknotes-windows/src/TaskNotes.Windows.Host/A.cs|Foo": 31,
        "CA1505|packages/tasknotes-windows/src/TaskNotes.Windows.Host/A.cs|Foo": 17,
        "CA1506|packages/tasknotes-windows/src/TaskNotes.Windows.Host/B.cs|Bar": 40,
      },
    });

    const failures = compareBaselinesAgainstMergeBase(previous, current);
    expect(failures).toHaveLength(3);
    expect(failures[0]).toContain("Baseline loosened CA1502");
    expect(failures[1]).toContain("Baseline loosened CA1505");
    expect(failures[2]).toContain("Baseline added new entry CA1506");
  });

  it("serializes baseline keys in deterministic code-point order", () => {
    const text = serializeBaseline(
      new Map([
        ["CA1506|b|B", 40],
        ["CA1502|a|A", 25],
      ]),
    );
    expect(text.indexOf("CA1502|a|A")).toBeLessThan(text.indexOf("CA1506|b|B"));
  });

  it("normalizes cached SARIF URIs even when an ancestor directory is named packages", () => {
    const baseline = parseBaseline({
      schemaVersion: 1,
      metrics: {
        "CA1502|packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs|ApplyCommandToEntities": 95,
      },
    });
    const doc = sarifDoc([
      metricResult({
        ruleId: "CA1502",
        uri: "file:///srv/packages/monorepo/packages/tasknotes-windows/src/TaskNotes.Windows.Host/FacetSqliteCache.cs",
        text: "'ApplyCommandToEntities' has a cyclomatic complexity of '95'.",
      }),
    ]);

    const result = evaluateSarifDocuments([doc], baseline, REPO_ROOT);
    expect(result.failures).toEqual([]);
  });
});
