import { describe, expect, test } from "vitest";
import { goTestJsonToJUnit, injectJsonFlag } from "./go-test-junit.ts";

describe("go-test-junit", () => {
  test("injects -json after the go test subcommand", () => {
    expect(
      injectJsonFlag([
        "-C",
        "reproduction/pms-runner",
        "test",
        "-race",
        "./...",
      ]),
    ).toEqual([
      "-C",
      "reproduction/pms-runner",
      "test",
      "-json",
      "-race",
      "./...",
    ]);
    expect(injectJsonFlag(["test", "-json", "./..."])).toEqual([
      "test",
      "-json",
      "./...",
    ]);
  });

  test("converts go test -json lines into per-testcase JUnit XML", () => {
    const jsonl = [
      JSON.stringify({ Action: "run", Package: "pkg/a", Test: "TestPass" }),
      JSON.stringify({
        Action: "pass",
        Package: "pkg/a",
        Test: "TestPass",
        Elapsed: 0.12,
      }),
      JSON.stringify({ Action: "run", Package: "pkg/a", Test: "TestFail" }),
      JSON.stringify({
        Action: "output",
        Package: "pkg/a",
        Test: "TestFail",
        Output: "boom\n",
      }),
      JSON.stringify({
        Action: "fail",
        Package: "pkg/a",
        Test: "TestFail",
        Elapsed: 0.34,
      }),
      JSON.stringify({ Action: "skip", Package: "pkg/a", Test: "TestSkip" }),
    ].join("\n");

    const xml = goTestJsonToJUnit(jsonl, "fallback", 1);
    expect(xml).toContain('tests="3"');
    expect(xml).toContain('failures="1"');
    expect(xml).toContain('skipped="1"');
    expect(xml).toContain('name="TestPass"');
    expect(xml).toContain('name="TestFail"');
    expect(xml).toContain('message="boom"');
    expect(xml).toContain('name="TestSkip"');
    expect(xml).toContain("<skipped");
  });
});
