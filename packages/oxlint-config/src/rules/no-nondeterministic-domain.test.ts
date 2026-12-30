import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noNondeterministicDomain } from "./no-unsafe-security-patterns.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ok = (code: string, filename = "src/domain/a.ts") => ({ code, filename });
const bad = (
  code: string,
  messageId: "noCurrentDate" | "noDateNow" | "noMathRandom",
  filename = "src/domain/a.ts",
) => ({ code, filename, errors: [{ messageId }] });

new RuleTester().run("no-nondeterministic-domain", noNondeterministicDomain, {
  valid: [
    ok("new Date(1_700_000_000_000);"),
    ok('new Date("2026-01-01T00:00:00.000Z");'),
    ok("new Date(2026, 0, 1);"),
    ok("const x = [new Date(), Date.now(), Math.random()];", "src/server/a.ts"),
    ok(
      "const x = [new Date(), Date.now(), Math.random()];",
      "src/domain/a.test.ts",
    ),
    ok(
      "const x = [new Date(), Date.now(), Math.random()];",
      "src/domain/__tests__/a.ts",
    ),
  ],
  invalid: [
    bad("new Date();", "noCurrentDate"),
    bad("new globalThis.Date();", "noCurrentDate", "src/domain/sub/a.tsx"),
    bad("Date.now();", "noDateNow"),
    bad("Math.random();", "noMathRandom"),
    bad("globalThis.Math.random();", "noMathRandom", "domain/a.ts"),
  ],
});
