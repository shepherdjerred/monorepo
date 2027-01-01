import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { maxEffectiveParams } from "./index.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ok = (
  code: string,
  filename = "src/server/handler.ts",
  options?: [{ max?: number }],
) => ({ code, filename, ...(options === undefined ? {} : { options }) });
const bad = (code: string, options?: [{ max?: number }]) => ({
  code,
  filename: "src/server/handler.ts",
  ...(options === undefined ? {} : { options }),
  errors: [{ messageId: "tooManyEffectiveParams" as const }],
});

new RuleTester().run("max-effective-params", maxEffectiveParams, {
  valid: [
    ok("function f(a: number, b: number, c: number, d: number, e: number) {}"),
    ok(
      "function f(this: Ctx, a: number, b: number, c: number, d: number, e: number) {}",
    ),
    ok("function f({ a, b, c, d, e }: Opts) {}"),
    ok("function f({ a, b, c, d, e }: Opts = {}) {}"),
    ok("function f(id: string, ctx: Ctx, { a, b, c }: Opts) {}"),
    ok(
      "const f = ([k, v]: [string, number], a: number, b: number, c: number, d: number) => [k, v, a, b, c, d];",
    ),
    ok("function f({}: Opts, a: number, b: number, c: number, d: number) {}"),
    ok("function f({ config: { host, port, tls, timeout }, logger }: Opts) {}"),
    ok("function f({ a, b, c, d, e, g }: Opts) {}", "src/server/handler.ts", [
      { max: 6 },
    ]),
    ok(
      "function f({ a, b, c, d, e, g }: Opts) {}",
      "src/server/handler.test.ts",
    ),
    ok(
      "const f = (a: number, b: number, c: number, d: number, e: number, g: number) => {};",
      "packages/app/test/h.ts",
    ),
    ok(
      "function Card({ a, b, c, d, e, g }: Props) {}",
      "packages/app/fixtures/c.tsx",
    ),
  ],
  invalid: [
    bad(
      "function f(a: number, b: number, c: number, d: number, e: number, g: number) {}",
    ),
    bad("function f({ a, b, c, d, e, g }: Opts) {}"),
    bad("function f({ a, b, c, d, e, ...rest }: Opts) {}"),
    bad("const f = ({ a, b, c, d, e, g }: Opts = {}) => {};"),
    bad("function f(id: string, ctx: Ctx, { a, b, c, d }: Opts) {}"),
    bad("class Svc { run(id: string, { a, b, c, d, e }: Opts) {} }"),
    bad(
      "class Svc { constructor(private a: number, private b: number, private c: number, private d: number, private e: number, private g: number) {} }",
    ),
    bad("function f({ a, b, c, d }: Opts) {}", [{ max: 3 }]),
  ],
});
