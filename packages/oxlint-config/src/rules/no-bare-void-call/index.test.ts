import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noBareVoidCall } from "./index.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ok = (code: string, filename = "src/server/worker.ts") => ({
  code,
  filename,
});

const bad = (code: string, filename = "src/server/worker.ts") => ({
  code,
  filename,
  errors: [{ messageId: "noBareVoidCall" as const }],
});

new RuleTester().run("no-bare-void-call", noBareVoidCall, {
  valid: [
    // Awaited calls and non-call void expressions
    ok("async function run() { await doSomethingAsync(); }"),
    ok("const undef = void 0;"),
    ok("void someVariable;"),
    ok("const fn = () => void doSomethingAsync();"),

    // React .tsx / .jsx files are exempt (idiomatic in event handlers)
    ok("void handleClick();", "src/client/Button.tsx"),
    ok("void submitForm();", "packages/app/src/components/Form.jsx"),

    // Test and fixture exemptions
    ok("void doSomethingAsync();", "src/server/worker.test.ts"),
    ok("void doSomethingAsync();", "src/server/worker.spec.ts"),
    ok("void doSomethingAsync();", "packages/app/test/helper.ts"),
    ok("void doSomethingAsync();", "packages/app/tests/helper.ts"),
    ok("void doSomethingAsync();", "packages/app/__tests__/helper.ts"),
    ok("void doSomethingAsync();", "packages/app/fixtures/mock.ts"),
    ok("void doSomethingAsync();", "packages/app/e2e/flow.ts"),
  ],
  invalid: [
    bad("void doSomethingAsync();"),
    bad("void client.flush();"),
    bad("void client?.flush();"),
    bad("void (async () => { await work(); })();"),
    bad("void scheduleJob();", "packages/delivery/src/server/loop.mts"),
  ],
});
