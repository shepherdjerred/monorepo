import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noZodAsCast } from "./index.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ok = (code: string, filename = "src/server/handler.ts") => ({
  code,
  filename,
});
type Id = "uncheckedZodCustom" | "zodAny" | "zodParseAsCast" | "asZodInferCast";
const bad = (code: string, messageId: Id) => ({
  code,
  filename: "src/server/handler.ts",
  errors: [{ messageId }],
});

new RuleTester().run("no-zod-as-cast", noZodAsCast, {
  valid: [
    ok('const Fn = z.custom<() => void>((v) => typeof v === "function");'),
    ok("const Obj = z.custom<Foo>((v) => Inner.safeParse(v).success);"),
    ok("const Guarded = z.custom<Bar>(isBar);"),
    ok("const Checked = UserSchema.parse(raw) satisfies User;"),
    ok("const widened = UserSchema.parse(raw) as unknown;"),
    ok("const literal = UserSchema.parse(raw) as const;"),
    ok("const rawJson = JSON.parse(text) as unknown;"),
    ok("const dateMs = Date.parse(text) as number;"),
    ok("const parsedPath = path.parse(p) as PathInfo;"),
    ok("const x = value as Foo;"),
    ok("const S = z.custom<Foo>();", "src/server/handler.test.ts"),
    ok("const S = z.custom<Foo>(() => true);", "src/server/handler.spec.ts"),
    ok("const S = z.any();", "packages/app/test/helper.ts"),
    ok(
      "const x = UserSchema.parse(raw) as Admin;",
      "packages/app/fixtures/a.ts",
    ),
    ok("const x = raw as z.infer<typeof UserSchema>;", "packages/app/e2e/a.ts"),
  ],
  invalid: [
    bad("const S = z.custom<Foo>();", "uncheckedZodCustom"),
    bad("const S = zod.custom<Foo>();", "uncheckedZodCustom"),
    bad("const S = Zod.custom<Foo>();", "uncheckedZodCustom"),
    bad("const S = z.custom<Foo>(undefined);", "uncheckedZodCustom"),
    bad("const S = z.custom<Foo>(null);", "uncheckedZodCustom"),
    bad("const S = z.custom<Foo>(() => true);", "uncheckedZodCustom"),
    bad("const S = z.custom<Foo>((_v) => true);", "uncheckedZodCustom"),
    bad(
      "const S = z.custom<Foo>(() => { return true; });",
      "uncheckedZodCustom",
    ),
    bad(
      "const S = z.custom<Foo>(function () { return true; });",
      "uncheckedZodCustom",
    ),
    bad("const S = z.any();", "zodAny"),
    bad("const S = zod.any();", "zodAny"),
    bad("const S = Zod.any();", "zodAny"),
    bad("const x = UserSchema.parse(raw) as Admin;", "zodParseAsCast"),
    bad(
      "const x = (UserSchema.parse(raw) as unknown) as Admin;",
      "zodParseAsCast",
    ),
    bad(
      "const x = (UserSchema.parse(raw) satisfies User) as Admin;",
      "zodParseAsCast",
    ),
    bad(
      "const x = (await UserSchema.parseAsync(raw)) as Admin;",
      "zodParseAsCast",
    ),
    bad("const x = UserSchema.safeParse(raw).data as Admin;", "zodParseAsCast"),
    bad(
      "const x = (await UserSchema.safeParseAsync(raw)).data as Admin;",
      "zodParseAsCast",
    ),
    bad("const x = UserSchema.safeParse(raw) as SafeResult;", "zodParseAsCast"),
    bad("const x = <Admin>UserSchema.parse(raw);", "zodParseAsCast"),
    bad("const x = raw as z.infer<typeof UserSchema>;", "asZodInferCast"),
    bad("const x = raw as z.output<typeof UserSchema>;", "asZodInferCast"),
    bad("const x = raw as z.input<typeof UserSchema>;", "asZodInferCast"),
    bad("const x = raw as Zod.infer<typeof UserSchema>;", "asZodInferCast"),
    bad("const x = <z.infer<typeof UserSchema>>raw;", "asZodInferCast"),
  ],
});
