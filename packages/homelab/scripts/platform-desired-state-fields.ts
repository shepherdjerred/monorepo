import { z } from "zod";

export const nonEmptyString = z.string().min(1);
export const optionalNonEmptyString = nonEmptyString.optional();
export const resourceMap = <Schema extends z.ZodType>(schema: Schema) =>
  z.record(nonEmptyString, schema);
export const schemaReference = z.literal(
  "../platform-desired-state.schema.json",
);

// OpenTofu creates these items and CDK8s references them by title.
export const onePasswordItemTitle = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,62}$/u);
