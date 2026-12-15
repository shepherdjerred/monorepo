import { z } from "zod";
import { defineConfig } from "@shepherdjerred/config/index.ts";
import { createEnvSource } from "@shepherdjerred/config/sources/env.ts";

export function createInvalidPortResolver() {
  return defineConfig({
    definition: {
      port: {
        schema: z.coerce.number().int().positive(),
        sources: ["env", "default"],
        default: 8080,
      },
    } as const,
    sources: { env: createEnvSource({ PORT: "not-a-number" }) },
  });
}
