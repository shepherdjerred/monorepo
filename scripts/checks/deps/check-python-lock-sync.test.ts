import { describe, expect, test } from "vitest";
import {
  checkPythonLockSync,
  pythonLockViolations,
} from "./check-python-lock-sync.ts";

describe("Python dev lock sync", () => {
  test("the checked-in lock matches Pyright's exact requirements", async () => {
    await checkPythonLockSync();
  });

  test("normalizes project names and ignores hashes and transitive markers", () => {
    const lock = [
      "types-pyyaml==6.0.1 \\",
      "    --hash=sha256:abc",
      "    # via -r scripts/python-dev-requirements.txt",
      "other==0.1 ; sys_platform == 'linux' \\",
      "    # via types-pyyaml",
    ].join("\n");
    expect(
      pythonLockViolations("# comment\r\n\r\nTypes._PyYAML==6.0.1\r\n", lock),
    ).toEqual([]);
  });

  test("reports every stale or missing direct pin in one pass", () => {
    const problems = pythonLockViolations(
      "PyYAML==6.0.5\nonnx==1.24.0",
      "pyyaml==6.0.4 \\",
    );
    expect(problems).toEqual([
      expect.stringContaining("pyyaml==6.0.5"),
      "Missing lock entry for onnx",
    ]);
  });

  test("reports a removed direct pin still annotated by uv", () => {
    expect(
      pythonLockViolations(
        "a==1",
        "a==1\nb==2\n    # via\n    #   -r scripts/python-dev-requirements.txt",
      ),
    ).toEqual(["b is still locked as a direct dependency"]);
  });

  test.each([
    ["a>=1", "a==1", "exact Python pin"],
    ["a==1\nA==1", "a==1", "Duplicate requirement"],
    ["a==1", "a==1\na==1", "Duplicate lock entry"],
    ["a==1", "a==1 ; sys_platform == 'linux'", "all platforms"],
  ])("rejects ambiguous inputs %s and %s", (requirements, lock, reason) => {
    expect(pythonLockViolations(requirements, lock)).toContainEqual(
      expect.stringContaining(reason),
    );
  });
});
