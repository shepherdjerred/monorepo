import { createHash } from "node:crypto";
import type { z } from "zod";

type Json = z.infer<ReturnType<typeof z.json>>;

/** UTF-16 code-unit order is deterministic across locales and supported JS runtimes. */
function canonicalOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  return typeof value !== "object" || value === null
    ? value
    : Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .sort(([left], [right]) => canonicalOrder(left, right))
          .map(([key, item]) => [key, canonical(item)]),
      );
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

export function snapshotHash(value: Json): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
