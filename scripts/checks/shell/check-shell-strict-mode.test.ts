import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  checkRepository,
  evaluate,
  parseSet,
  strictModeProblem,
} from "./check-shell-strict-mode.ts";

describe("parseSet", () => {
  test("reads combined flags and -o options", () => {
    const options = parseSet("set -Eeuo pipefail");
    expect([...(options?.letters ?? [])].toSorted()).toEqual([
      "E",
      "e",
      "o",
      "u",
    ]);
    expect([...(options?.names ?? [])]).toEqual(["pipefail"]);
  });

  test("returns undefined for a command that is not set", () => {
    expect(parseSet("export FOO=1")).toBeUndefined();
  });
});

describe("strictModeProblem", () => {
  test("accepts the bash and POSIX headers", () => {
    expect(
      strictModeProblem("#!/usr/bin/env bash\n# doc\nset -euo pipefail\n"),
    ).toBeUndefined();
    expect(strictModeProblem("#!/bin/sh\nset -eu\n")).toBeUndefined();
  });

  test("accepts pipefail enabled on a later guarded line in bash", () => {
    expect(
      strictModeProblem(
        '#!/usr/bin/env bash\nset -eu\ncase "${BASH_VERSION:-}" in "") ;; *) set -o pipefail ;; esac\n',
      ),
    ).toBeUndefined();
  });

  test("rejects a script with no header", () => {
    expect(strictModeProblem("#!/bin/bash\necho hi\n")).toContain(
      "first statement is not `set`",
    );
  });

  test("rejects a header that lacks -u or -e", () => {
    expect(strictModeProblem("#!/bin/sh\nset -e\n")).toContain("-e and -u");
    expect(strictModeProblem("#!/bin/sh\nset -u\n")).toContain("-e and -u");
  });

  test("rejects bash without pipefail but not sh", () => {
    expect(strictModeProblem("#!/bin/bash\nset -eu\n")).toBe(
      "bash script does not enable pipefail",
    );
    expect(strictModeProblem("#!/bin/sh\nset -eu\n")).toBeUndefined();
  });

  test("rejects a command that runs before the header", () => {
    expect(
      strictModeProblem("#!/bin/bash\ncd /tmp\nset -euo pipefail\n"),
    ).toContain("first statement is not `set`");
  });
});

describe("evaluate", () => {
  const good = "#!/bin/sh\nset -eu\n";
  const bad = "#!/bin/sh\necho hi\n";

  test("reports a failing script", () => {
    const result = evaluate(new Map([["a.sh", bad]]), {});
    expect(result.failures).toHaveLength(1);
  });

  test("an exemption silences a failing script", () => {
    expect(
      evaluate(new Map([["a.sh", bad]]), { "a.sh": "why" }).failures,
    ).toEqual([]);
  });

  test("a stale or dangling exemption fails", () => {
    expect(
      evaluate(new Map([["a.sh", good]]), { "a.sh": "why" }).failures,
    ).toEqual(["a.sh: now passes; remove it from strict-mode-exemptions.json"]);
    expect(evaluate(new Map(), { "gone.sh": "why" }).failures).toHaveLength(1);
  });
});

describe("checkRepository", () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    process.chdir(originalCwd);
  });

  test("the repository's own shell scripts all open in strict mode", async () => {
    process.chdir(path.resolve(import.meta.dirname, "..", "..", ".."));

    const result = await checkRepository();

    expect(result.failures).toEqual([]);
    expect(result.checked).toBeGreaterThan(0);
    expect(result.exempt).toBeGreaterThanOrEqual(0);
  });
});
