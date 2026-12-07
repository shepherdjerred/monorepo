import { describe, expect, test } from "vitest";
import {
  parseCoberturaXml,
  parseCoverage,
  parseGoCoverage,
  parseLcov,
} from "./coverage-parser.ts";

describe("parseLcov", () => {
  test("aggregates multi-file LCOV summary directives", () => {
    const sample = `
TN:
SF:src/a.ts
FN:1,add
FNDA:3,add
FNF:2
FNH:1
DA:1,3
DA:2,0
LF:10
LH:8
BRF:4
BRH:3
end_of_record
SF:src/b.ts
FNF:3
FNH:3
LF:20
LH:15
BRF:6
BRH:4
end_of_record
`;
    expect(parseLcov(sample)).toEqual({
      linesTotal: 30,
      linesCovered: 23,
      functionsTotal: 5,
      functionsCovered: 4,
      branchesTotal: 10,
      branchesCovered: 7,
    });
  });

  test("falls back to DA/FNDA/BRDA lines when summary directives are absent", () => {
    const sample = `
SF:src/fallback.ts
FNDA:2,init
FNDA:0,unused
DA:1,2
DA:2,1
DA:3,0
BRDA:2,0,0,1
BRDA:2,0,1,0
BRDA:3,1,0,-
end_of_record
`;
    expect(parseLcov(sample)).toEqual({
      linesTotal: 3,
      linesCovered: 2,
      functionsTotal: 2,
      functionsCovered: 1,
      branchesTotal: 3,
      branchesCovered: 1,
    });
  });

  test("returns zeros for empty input", () => {
    expect(parseLcov("")).toEqual({
      linesTotal: 0,
      linesCovered: 0,
      functionsTotal: 0,
      functionsCovered: 0,
      branchesTotal: 0,
      branchesCovered: 0,
    });
  });
});

describe("parseGoCoverage", () => {
  test("sums statements and covered statements across blocks", () => {
    const sample = `
mode: atomic
github.com/shepherdjerred/monorepo/pkg/a.go:10.2,14.12 4 2
github.com/shepherdjerred/monorepo/pkg/a.go:15.2,18.12 3 0
github.com/shepherdjerred/monorepo/pkg/b.go:5.1,9.2 5 1
`;
    expect(parseGoCoverage(sample)).toEqual({
      linesTotal: 12,
      linesCovered: 9,
      functionsTotal: 0,
      functionsCovered: 0,
      branchesTotal: 0,
      branchesCovered: 0,
    });
  });

  test("ignores mode header and blank lines", () => {
    expect(parseGoCoverage("mode: set\n\n")).toEqual({
      linesTotal: 0,
      linesCovered: 0,
      functionsTotal: 0,
      functionsCovered: 0,
      branchesTotal: 0,
      branchesCovered: 0,
    });
  });
});

describe("parseCoberturaXml", () => {
  test("reads root attributes and method coverage", () => {
    const sample = `<?xml version="1.0" encoding="utf-8"?>
<coverage line-rate="0.75" branch-rate="0.5" lines-covered="30" lines-valid="40" branches-covered="5" branches-valid="10">
  <packages>
    <package name="TaskNotes.Core">
      <classes>
        <class name="SyncEngine" filename="SyncEngine.cs">
          <methods>
            <method name="PullAsync" signature="()" line-rate="1.0">
              <lines><line number="10" hits="4" /></lines>
            </method>
            <method name="PushAsync" signature="()" line-rate="0.0">
              <lines><line number="20" hits="0" /></lines>
            </method>
            <method name="Reconcile" signature="()">
              <lines><line number="30" hits="2" /></lines>
            </method>
          </methods>
        </class>
      </classes>
    </package>
  </packages>
</coverage>`;
    expect(parseCoberturaXml(sample)).toEqual({
      linesTotal: 40,
      linesCovered: 30,
      functionsTotal: 3,
      functionsCovered: 2,
      branchesTotal: 10,
      branchesCovered: 5,
    });
  });

  test("falls back to line elements when root attributes are missing", () => {
    const sample = `<coverage>
  <lines>
    <line number="1" hits="3" branch="true" condition-coverage="50% (1/2)" />
    <line number="2" hits="0" branch="false" />
  </lines>
</coverage>`;
    expect(parseCoberturaXml(sample)).toEqual({
      linesTotal: 2,
      linesCovered: 1,
      functionsTotal: 0,
      functionsCovered: 0,
      branchesTotal: 2,
      branchesCovered: 1,
    });
  });
});

describe("parseCoverage dispatch", () => {
  test("dispatches by format", () => {
    expect(
      parseCoverage("go", "mode: set\npkg/x.go:1.1,2.2 2 1").linesCovered,
    ).toBe(2);
    expect(
      parseCoverage("lcov", "SF:x.ts\nLF:5\nLH:4\nend_of_record").linesCovered,
    ).toBe(4);
    expect(
      parseCoverage(
        "cobertura",
        '<coverage lines-valid="5" lines-covered="3" />',
      ).linesCovered,
    ).toBe(3);
  });
});
