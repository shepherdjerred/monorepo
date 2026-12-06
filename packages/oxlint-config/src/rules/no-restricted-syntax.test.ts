import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noRestrictedSyntax } from "./no-restricted-syntax.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester();

ruleTester.run("no-restricted-syntax", noRestrictedSyntax, {
  valid: [
    {
      code: "const ok = 1;",
      options: [
        {
          selector: "CallExpression[callee.name='forbidden']",
          message: "Do not call forbidden().",
        },
      ],
    },
  ],
  invalid: [
    {
      code: "forbidden();",
      options: [
        {
          selector: "CallExpression[callee.name='forbidden']",
          message: "Do not call forbidden().",
        },
      ],
      errors: [
        {
          messageId: "restrictedSyntax",
          data: { message: "Do not call forbidden()." },
        },
      ],
    },
    {
      code: "for (const k in obj) {}",
      options: ["ForInStatement"],
      errors: [
        {
          messageId: "restrictedSyntax",
          data: { message: "Using 'ForInStatement' is not allowed." },
        },
      ],
    },
  ],
});
