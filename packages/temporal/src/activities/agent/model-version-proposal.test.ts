import { describe, expect, it } from "vitest";
import {
  actionableVersionFindings,
  modelVersionProposalBranch,
  validateVersionReport,
} from "./model-version-proposal.ts";

const REVISION = "a".repeat(40);
const FINDING = {
  kind: "upgrade",
  model: "claude-sonnet-5",
  replacement: "claude-sonnet-5-5",
  reason: "The replacement supports the same route",
  path: "packages/example/src/defaults.ts",
  line: 10,
};
const REPORT = {
  schemaVersion: 1,
  revision: REVISION,
  scannedFiles: 120,
  findings: [FINDING],
  edits: [{ path: FINDING.path, before: "previous", after: "proposed" }],
};

describe("model version proposal", () => {
  it("checks the revision and rejects out-of-scope paths", () => {
    expect(() => validateVersionReport(REPORT, "b".repeat(40))).toThrow(
      "revision",
    );
    for (const path of [
      "/tmp/file",
      "sandbox/archive/file",
      "a/../b",
      ".git/hooks/file",
      String.raw`a\b`,
    ]) {
      const report = { ...REPORT, edits: [{ ...REPORT.edits[0], path }] };
      expect(() => validateVersionReport(report, REVISION)).toThrow("invalid");
    }
    expect(validateVersionReport(REPORT, REVISION)).toEqual(REPORT);
  });

  it("keeps history and approved pins out of proposals", () => {
    const report = validateVersionReport(
      {
        ...REPORT,
        findings: [
          FINDING,
          { ...FINDING, kind: "pinned" },
          { ...FINDING, kind: "historical" },
          { ...FINDING, kind: "unresolved-usage" },
          { ...FINDING, kind: "expired-pin" },
        ],
      },
      REVISION,
    );
    expect(actionableVersionFindings(report).map(({ kind }) => kind)).toEqual([
      "upgrade",
      "expired-pin",
    ]);
  });

  it("uses a stable proposal branch after line movements and new findings in a file", () => {
    const first = modelVersionProposalBranch([FINDING]);
    expect(
      modelVersionProposalBranch([FINDING, { ...FINDING, line: 100 }]),
    ).toBe(first);
    expect(
      modelVersionProposalBranch([
        { ...FINDING, replacement: "claude-sonnet-6" },
      ]),
    ).not.toBe(first);
    expect(
      modelVersionProposalBranch([
        { ...FINDING, reason: "Provider announced a route change" },
      ]),
    ).not.toBe(first);
  });
});
