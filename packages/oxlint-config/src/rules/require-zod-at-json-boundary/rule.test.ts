import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { requireZodAtJsonBoundary } from "./rule.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester();

ruleTester.run("require-zod-at-json-boundary", requireZodAtJsonBoundary, {
  valid: [
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const data = MySchema.parse(JSON.parse(raw));",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const data = MySchema.safeParse(JSON.parse(raw));",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { return MySchema.parse(await res.json()); }",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { return MySchema.safeParse(await res.json()); }",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { return await MySchema.parseAsync(await res.json()); }",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { return await MySchema.safeParseAsync(JSON.parse(raw)); }",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { return MySchema.safeParse(await res.json().catch(() => null)); }",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const raw: unknown = JSON.parse(text);",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { const raw: unknown = await res.json(); return MySchema.parse(raw); }",
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "function parse(text: string) { let raw: unknown; try { raw = JSON.parse(text); } catch { return null; } return MySchema.parse(raw); }",
    },
    {
      filename: "packages/delivery/src/server/routes.ts",
      code: "function handle(c: { json: (body: unknown) => Response }) { return c.json({ ok: true }); }",
    },
    {
      filename: "packages/delivery/src/server/routes.ts",
      code: "const res = Response.json({ ok: true });",
    },
    {
      filename: "packages/delivery/src/shared/schema.ts",
      code: "const JsonSchema = z.json();",
    },
    {
      filename: "packages/delivery/src/logger.ts",
      code: "const fmt = winston.format.json();",
    },
    {
      filename: "packages/delivery/src/server/client.test.ts",
      code: "const data = JSON.parse(raw);",
    },
    {
      filename: "packages/delivery/src/fixtures/data.ts",
      code: "async function load(res: Response) { return await res.json(); }",
    },
    {
      filename: "packages/delivery/e2e/helpers.ts",
      code: "async function load(res: Response) { return await res.json(); }",
    },
    {
      filename: "packages/delivery/tests/helpers.ts",
      code: "const data = JSON.parse(raw);",
    },
  ],
  invalid: [
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const data = JSON.parse(raw);",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const data = JSON.parse(raw) as { id: string };",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "const data = globalThis.JSON.parse(raw);",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { const data = await res.json(); return data; }",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(res: Response) { return await res.json(); }",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "async function load(c: { req: { json: () => Promise<unknown> } }) { const body = await c.req.json(); return body; }",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "function parse(text: string) { let raw; try { raw = JSON.parse(text); } catch { return null; } return raw; }",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "let payload: unknown; function decode(raw: string) { let payload; payload = JSON.parse(raw); return payload; }",
      errors: [{ messageId: "unvalidatedJson" }],
    },
    {
      filename: "packages/delivery/src/server/client.ts",
      code: "let payload: unknown; function decode(payload: Record<string, string>, raw: string) { payload = JSON.parse(raw); return payload; }",
      errors: [{ messageId: "unvalidatedJson" }],
    },
  ],
});
