import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { requireFetchSignal } from "./rule.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester();

ruleTester.run("require-fetch-signal", requireFetchSignal, {
  valid: [
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { signal: AbortSignal.timeout(5000) });',
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { method: "POST", signal });',
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { "signal": controller.signal });',
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", init);',
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", buildInit());',
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { ...init, method: "POST" });',
    },
    {
      filename: "src/server/client.ts",
      code: "await fetch(...args);",
    },
    {
      filename: "src/server/client.ts",
      code: 'await globalThis.fetch("https://example.com", { signal: AbortSignal.timeout(1000) });',
    },
    {
      filename: "src/server/client.ts",
      code: 'await app.fetch(new Request("https://example.com"));',
    },
    {
      filename: "src/server/client.ts",
      code: 'await client.fetch("https://example.com");',
    },
    {
      filename: "src/server/client.test.ts",
      code: 'await fetch("https://example.com");',
    },
    {
      filename: "src/server/client.spec.ts",
      code: 'await fetch("https://example.com", { method: "GET" });',
    },
    {
      filename: "src/testing/helpers.ts",
      code: 'await fetch("https://example.com");',
    },
    {
      filename: "src/__tests__/api.ts",
      code: 'await fetch("https://example.com");',
    },
  ],
  invalid: [
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com");',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { method: "POST", body: "{}" });',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", {});',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", undefined);',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await globalThis.fetch("https://example.com");',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await window.fetch("https://example.com", { headers: {} });',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/activities/sync.ts",
      code: "await fetch(request);",
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { signal: null });',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { signal: undefined });',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", { signal: void 0 });',
      errors: [{ messageId: "missingSignal" }],
    },
    {
      filename: "src/server/client.ts",
      code: 'await fetch("https://example.com", void 0);',
      errors: [{ messageId: "missingSignal" }],
    },
  ],
});
