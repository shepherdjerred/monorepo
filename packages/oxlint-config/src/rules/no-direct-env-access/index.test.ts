import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noDirectEnvAccess } from "./index.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ok = (code: string, filename = "src/server/handler.ts") => ({
  code,
  filename,
});

const bad = (
  code: string,
  source: "process.env" | "Bun.env",
  filename = "src/server/handler.ts",
) => ({
  code,
  filename,
  errors: [{ messageId: "noDirectEnvAccess" as const, data: { source } }],
});

new RuleTester().run("no-direct-env-access", noDirectEnvAccess, {
  valid: [
    // Standard bundler/React NODE_ENV guard is exempted everywhere
    ok('const isProd = process.env.NODE_ENV === "production";'),
    ok('const isProd = process.env["NODE_ENV"] === "production";'),
    ok('const isProd = Bun.env.NODE_ENV === "production";'),
    ok("const { NODE_ENV } = process.env;"),
    ok("const { NODE_ENV: mode } = Bun.env;"),

    // Non-env objects are untouched
    ok("const x = other.env.FOO;"),
    ok("const x = config.API_KEY;"),

    // Typed config & bootstrap exemptions
    ok("export const key = process.env.API_KEY;", "src/config.ts"),
    ok("export const key = Bun.env.API_KEY;", "src/server/config/runtime.ts"),
    ok("export const key = process.env.API_KEY;", "src/env.ts"),
    ok("export const key = process.env.API_KEY;", "src/bootstrap.ts"),
    ok("export const key = process.env.OTEL_URL;", "src/observability.ts"),
    ok("export const key = process.env.OTEL_URL;", "src/instrumentation.ts"),
    ok(
      "export const key = process.env.API_KEY;",
      "packages/config/src/loader.ts",
    ),

    // Test & fixture exemptions
    ok("const x = process.env.API_KEY;", "src/server/handler.test.ts"),
    ok("const x = process.env.API_KEY;", "src/server/handler.spec.tsx"),
    ok("const x = Bun.env.API_KEY;", "packages/app/test/helper.ts"),
    ok("const x = process.env.API_KEY;", "packages/app/tests/helper.ts"),
    ok("const x = process.env.API_KEY;", "packages/app/__tests__/helper.ts"),
    ok("const x = process.env.API_KEY;", "packages/app/fixtures/env.ts"),
    ok("const x = process.env.API_KEY;", "packages/app/e2e/smoke.ts"),

    // CLI, build, and repo tooling exemptions
    ok("const x = process.env.CI;", "scripts/tools/check.ts"),
    ok("const x = Bun.env.CI;", "ci/scripts/build.ts"),
    ok("const x = process.env.CI;", "packages/app/scripts/migrate.ts"),
    ok("const x = process.env.PORT;", "packages/app/vite.config.ts"),
    ok("const x = process.env.HOME;", "packages/toolkit/src/commands/run.ts"),
    ok("const x = Bun.env.HOME;", "packages/dotfiles/bin/setup.ts"),
  ],
  invalid: [
    bad("const key = process.env.API_KEY;", "process.env"),
    bad('const key = process.env["API_KEY"];', "process.env"),
    bad("const key = process.env[dynamicKey];", "process.env"),
    bad("const key = process.env?.API_KEY;", "process.env"),
    bad("const key = globalThis.process.env.API_KEY;", "process.env"),
    bad("const key = Bun.env.API_KEY;", "Bun.env"),
    bad('const key = Bun.env["API_KEY"];', "Bun.env"),
    bad("const key = globalThis.Bun.env.API_KEY;", "Bun.env"),
    bad("const { API_KEY } = process.env;", "process.env"),
    bad("const { NODE_ENV, API_KEY } = process.env;", "process.env"),
    bad("const { ...rest } = process.env;", "process.env"),
    bad("const { API_KEY } = Bun.env;", "Bun.env"),
    bad(
      "const env = process.env; const enabled = env.FEATURE_ENABLED;",
      "process.env",
    ),
    bad("const { FEATURE_ENABLED } = { ...Bun.env };", "Bun.env"),
    bad("let env; env = process.env;", "process.env"),
    bad("consumeEnv(process.env);", "process.env"),
    bad(
      "let API_KEY; ({ API_KEY } = process.env);",
      "process.env",
      "packages/app/src/domain/service.ts",
    ),
    bad(
      "const port = process.env.PORT;",
      "process.env",
      "packages/app/src/config-helper.ts",
    ),
  ],
});
