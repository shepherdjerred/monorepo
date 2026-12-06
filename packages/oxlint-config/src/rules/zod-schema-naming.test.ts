import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { zodSchemaNaming } from "./zod-schema-naming.js";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester();

ruleTester.run("zod-schema-naming", zodSchemaNaming, {
  valid: [
    "const UserSchema = z.object({ id: z.string() });",
    "const ItemSchema = z.string().min(1).describe('item');",
    "const ExtendedUserSchema = UserSchema.extend({ age: z.number() });",
    "const KindsSchema = listOf(z.enum(KINDS));",
    "const CatalogDocumentSchema = catalog.CatalogDocumentSchema;",
    'import { caseInsensitiveEnum } from "./schema-helpers.ts"; const DirectionSchema = caseInsensitiveEnum(["north"]);',
    "const LazySchema: z.ZodType<string> = makeValue();",
    "const jsonSchema = { type: 'object', properties: {} };",
    "const prismaSchema = 'model User {}';",
    "let dynamicSchema = z.string();",
    "const regularConst = 42;",
  ],
  invalid: [
    {
      code: "const userSchema = z.object({ id: z.string() });",
      errors: [
        {
          messageId: "zodSchemaPascalCase",
          data: { name: "userSchema" },
        },
      ],
    },
    {
      code: "const extendedSchema = UserSchema.partial();",
      errors: [
        {
          messageId: "zodSchemaPascalCase",
          data: { name: "extendedSchema" },
        },
      ],
    },
    {
      code: "const CustomSchema = { type: 'object' };",
      errors: [
        {
          messageId: "nonZodSchemaCamelCase",
          data: { name: "CustomSchema" },
        },
      ],
    },
  ],
});
