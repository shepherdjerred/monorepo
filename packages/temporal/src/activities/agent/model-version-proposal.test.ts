import { stat } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  SCANNER_CLI_PATH,
  actionableVersionFindings,
  modelVersionProposalBranch,
  modelVersionReviewEvidence,
  proposalBody,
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
  it("resolves the in-repo model version scanner CLI path", async () => {
    const file = await stat(SCANNER_CLI_PATH);
    expect(file.isFile()).toBe(true);
  });

  it("bounds review evidence by count, field size, and encoded bytes", () => {
    const findings = Array.from({ length: 500 }, () => ({
      ...FINDING,
      reason: "😀".repeat(2000),
      model: "😀".repeat(2000),
      replacement: "😀".repeat(2000),
      path: "😀".repeat(2000),
      source: "😀".repeat(2000),
    }));
    const output = modelVersionReviewEvidence(REVISION, findings);
    const evidence = JSON.parse(output);
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(256 * 1024);
    expect(evidence.totalFindings).toBe(500);
    expect(evidence.exportedFindings).toBeGreaterThan(0);
    expect(evidence.exportedFindings).toBeLessThanOrEqual(100);
    expect(evidence.findings[0].reason.length).toBeLessThanOrEqual(512);
    expect(evidence.truncated).toBe(true);
    expect(
      JSON.parse(modelVersionReviewEvidence(REVISION, [FINDING])).truncated,
    ).toBe(false);
  });

  it("renders finding Markdown as inert bounded text", () => {
    const finding = {
      ...FINDING,
      reason:
        "[reason](https://example.com) ![image](https://example.com) *emphasis* `code` <tag>",
    };
    const body = proposalBody(
      [finding],
      validateVersionReport(REPORT, REVISION),
      true,
      false,
    );
    expect(body).not.toContain("[reason](");
    expect(body).not.toContain("![image](");
    expect(body).not.toContain("*emphasis*");
    expect(body).not.toContain("<tag>");
    expect(body).toContain("&#91;reason&#93;");
  });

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
      "unresolved-usage",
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
