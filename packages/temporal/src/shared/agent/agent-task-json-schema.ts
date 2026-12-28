import { createHash } from "node:crypto";
import { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
import { z } from "zod/v4";

export function stripClaudeSchemaAnnotations(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => stripClaudeSchemaAnnotations(entry));
  }
  const record = z.record(z.string(), z.unknown()).safeParse(value);
  if (!record.success) return value;

  const normalized: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record.data)) {
    if (
      (key === "$schema" && typeof entry === "string") ||
      (key === "format" && typeof entry === "string")
    ) {
      continue;
    }
    normalized[key] = stripClaudeSchemaAnnotations(entry);
  }
  return normalized;
}

export function jsonSchemaFingerprint(schema: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(schema))
    .digest("hex")
    .slice(0, 16);
}
