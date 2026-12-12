import { z } from "zod";

export const PropertyFilterOperatorSchema = z
  .enum(["exact", "exact_ci", "neq", "neq_ci", "contains"])
  .default("exact");
