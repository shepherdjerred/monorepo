import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { preferZodValidation } from "./prefer-zod-validation.ts";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: false,
    },
  },
});

ruleTester.run("prefer-zod-validation", preferZodValidation, {
  valid: [
    { code: `if (typeof obj.field === "string") { console.log(obj.field); }` },
    {
      code: `if (typeof obj.nested.value === "string") { console.log(obj.nested.value); }`,
    },
    { code: `if (data.user.profile.settings.theme === "dark") { }` },
    { code: `if (obj.field instanceof Error) { console.log(obj.field); }` },
    { code: `if (obj.value instanceof MyClass) { console.log(obj.value); }` },
    { code: `if (typeof obj.a === "string" && typeof obj.b === "number") { }` },
    { code: `const result = schema.safeParse(data);` },
    { code: `const user = schema.parse(data); console.log(user.name.first);` },
    { code: `if (obj && typeof obj.field === "string") { }` },
    { code: `if (typeof obj === "object") { }` },
    { code: `if ("field" in obj) { }` },
    { code: `if (typeof obj === "object" && "field" in other) { }` },
    // Scattered checks on one value outside a single condition are not a chain.
    {
      code: `if (typeof obj.field === "string") { const x = typeof obj.field === "number"; }`,
    },
    {
      code: `if (typeof user.profile.role === "string") { } if (typeof user.profile.role === "admin") { }`,
    },
    {
      code: `if (obj.error instanceof Error) { const isErr = obj.error instanceof Error; }`,
    },
    {
      code: `function f(input) { return typeof input.value === "string"; } function g(input) { return typeof input.value === "number"; }`,
    },
    {
      code: `const kind = typeof v.x === "string" ? "s" : typeof v.x === "number" ? "n" : "o";`,
    },
    // Many checks spread over different values do not add up.
    {
      code: `if (typeof a === "string" && typeof b === "number" && typeof c === "boolean") { }`,
    },
    {
      code: `if (typeof a.x === "string" || typeof b.y === "number" || c instanceof Error) { }`,
    },
    {
      code: `if (typeof a.x === "string" && typeof b.x === "string" && typeof c.x === "string" && typeof d.x === "string") { }`,
    },
    // Under the threshold.
    { code: `if (typeof v.a === "string" && typeof v.b === "number") { }` },
    {
      code: `if (typeof v.a === "string" && typeof v.b === "number" && typeof v.c === "boolean") { }`,
      options: [{ minChecks: 4 }],
    },
    // `??` ends a chain, so checks on either side of it are separate conditions.
    {
      code: `const ok = (typeof v.a === "string" && typeof v.b === "string") ?? typeof v.c === "string";`,
    },
    // Subjects without a static root (calls, this, dynamic keys) are not grouped.
    {
      code: `if (typeof get().a === "string" && typeof get().b === "string" && typeof get().c === "string") { }`,
    },
    {
      code: `if (typeof this.a === "string" && typeof this.b === "string" && typeof this.c === "string") { }`,
    },
    {
      code: `if (typeof v[k1] === "string" && typeof v[k2] === "string" && typeof v[k3] === "string") { }`,
    },
    // A nested function is not part of the outer chain.
    {
      code: `const ok = typeof v.a === "string" && items.every((v) => typeof v.b === "string" && typeof v.c === "string");`,
    },
  ],
  invalid: [
    {
      code: `if (typeof v.a === "string" && typeof v.b === "number" && typeof v.c === "boolean") { }`,
      errors: [
        { messageId: "complexTypeChecking", data: { count: "3", name: "v" } },
      ],
    },
    {
      code: `if (typeof v === "object" && v !== null && typeof v.a === "string" && typeof v.b === "number") { }`,
      errors: [
        { messageId: "complexTypeChecking", data: { count: "3", name: "v" } },
      ],
    },
    {
      code: `if (e instanceof A || e instanceof B || e instanceof C) { }`,
      errors: [
        { messageId: "complexTypeChecking", data: { count: "3", name: "e" } },
      ],
    },
    // A long chain on one value is reported once, with its own count.
    {
      code: `const ok = typeof payload.id === "string" && typeof payload.name === "string" && payload.createdAt instanceof Date && "tags" in payload && typeof payload.meta?.owner === "string";`,
      errors: [
        {
          messageId: "complexTypeChecking",
          data: { count: "5", name: "payload" },
        },
      ],
    },
    // Optional chains, non-null assertions and literal keys share their root.
    {
      code: `if (typeof v?.a === "string" && typeof v!.b === "number" && typeof v["c"] === "boolean") { }`,
      errors: [
        { messageId: "complexTypeChecking", data: { count: "3", name: "v" } },
      ],
    },
    // The busiest value is named when another value is also checked.
    {
      code: `if (typeof a.x === "string" && typeof v.a === "string" && typeof v.b === "string" && typeof v.c === "string") { }`,
      errors: [
        { messageId: "complexTypeChecking", data: { count: "3", name: "v" } },
      ],
    },
    {
      code: `if (typeof v.a === "string" && typeof v.b === "number") { }`,
      options: [{ minChecks: 2 }],
      errors: [
        { messageId: "complexTypeChecking", data: { count: "2", name: "v" } },
      ],
    },
    {
      code: `const isValid = obj && typeof obj === "object" && "field" in obj && typeof obj.field === "string";`,
      errors: [{ messageId: "objectTypeCheck" }],
    },
    {
      code: `const isAdmin = member && typeof member === "object" && "permissions" in member && member.permissions && typeof member.permissions.has === "function";`,
      errors: [{ messageId: "objectTypeCheck" }],
    },
    {
      code: `const valid = typeof obj === "object" && "prop" in obj && obj.prop instanceof Error;`,
      errors: [{ messageId: "objectTypeCheck" }],
    },
    {
      code: `if (typeof obj === "object" && "field" in obj) { }`,
      errors: [{ messageId: "objectTypeCheck" }],
    },
    {
      code: `if (obj && typeof obj === "object" && "field" in obj) { }`,
      errors: [{ messageId: "objectTypeCheck" }],
    },
    {
      code: `if (opponent && typeof opponent === "object" && "championName" in opponent && typeof opponent.championName === "string") { }`,
      errors: [{ messageId: "objectTypeCheck" }],
    },
    {
      code: `if (typeof data === "object" && "name" in data && "age" in data) { }`,
      errors: [{ messageId: "objectTypeCheck" }],
    },
  ],
});
