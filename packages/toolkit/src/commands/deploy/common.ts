import { parseArgs } from "node:util";
import { IdentifierSchema } from "@shepherdjerred/delivery/contract";
import { z } from "zod";

/** Shared argument contract; specialized commands never import the router. */
export function parseDeployArgs(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      machine: { type: "boolean", default: false },
      url: { type: "string" },
      "request-id": { type: "string" },
      "expected-generation": { type: "string" },
      "expected-worker-generation": { type: "string" },
      reason: { type: "string" },
      "operation-id": { type: "string" },
      "plan-fingerprint": { type: "string" },
      "failed-approval-proof": { type: "boolean" },
      decision: { type: "string" },
      timeout: { type: "string" },
      interval: { type: "string" },
      file: { type: "string" },
      "prune-selected": { type: "string" },
      override: { type: "boolean", default: false },
      "force-while-on-main": { type: "boolean", default: false },
      abandon: { type: "boolean", default: false },
      pending: { type: "boolean", default: false },
      recipe: { type: "string" },
      configuration: { type: "string" },
      stage: { type: "string" },
      evidence: { type: "string" },
      step: { type: "string" },
      environment: { type: "string" },
      service: { type: "string" },
      status: { type: "string" },
      cursor: { type: "string" },
    },
  });
}
export type DeployOptions = ReturnType<typeof parseDeployArgs>["values"];

export function required(value: string | undefined): string {
  if (value === undefined || value === "")
    throw new Error("Explicit target is required");
  return value;
}
export function generation(value: string): number {
  return z.coerce.number().int().nonnegative().parse(value);
}
export function seconds(value: string): number {
  return z.coerce.number().int().min(1).max(86_400).parse(value);
}
export function identifier(value: unknown): string {
  return IdentifierSchema.parse(value);
}
