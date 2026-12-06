import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { namingConvention } from "./naming-convention.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester();

ruleTester.run("naming-convention", namingConvention, {
  valid: [
    "function doWork(userId: string, _unused: number) { return userId; }",
    "function UserCard() { return null; }",
    "const MAX_RETRIES = 3;",
    "const camelCaseVar = 1;",
    "const PascalComponent = () => null;",
    "const userSchema = { type: 'object' };",
    "const { snake_prop: camelProp } = obj;",
    "let mutableCount = 0;",
    "type UserRecord<TItem> = { id: TItem };",
    "interface ApiClient { id: string; }",
    "class HttpClient {}",
    "enum Status { Active = 'active', NOT_FOUND = 'not_found' }",
    "function method(this: unknown, value: string) { return value; }",
  ],
  invalid: [
    {
      code: "function bad_func() {}",
      errors: [{ messageId: "invalidName" }],
    },
    {
      code: "let BAD_VAR = 1;",
      errors: [{ messageId: "invalidName" }],
    },
    {
      code: "const bad_const = 1;",
      errors: [{ messageId: "invalidName" }],
    },
    {
      code: "function fn(BadParam: string) { return BadParam; }",
      errors: [{ messageId: "invalidName" }],
    },
    {
      code: "type badType = string;",
      errors: [{ messageId: "invalidName" }],
    },
    {
      code: "enum Status { bad_member = 1 }",
      errors: [{ messageId: "invalidName" }],
    },
  ],
});
