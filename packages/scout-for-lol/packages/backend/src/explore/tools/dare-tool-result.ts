import {
  DareCardResultSchema,
  type DareCardResult,
} from "@scout-for-lol/data/model/dares/dare-tool-card.ts";
import {
  DareToolResultSchema,
  type DareToolResult,
} from "#src/explore/tools/dare-tool-schemas.ts";

export function dareToolResult(
  kind: string,
  message: string,
  data: unknown,
): DareToolResult {
  return DareToolResultSchema.parse({
    kind,
    message,
    data: data === undefined ? null : data,
  });
}

export function dareDomainResult(value: { kind: string }, message: string) {
  return dareToolResult(value.kind, message, value);
}

/** A result the web app draws a card from, checked against what it reads. */
export function dareCardResult(value: DareCardResult): DareToolResult {
  return DareToolResultSchema.parse(DareCardResultSchema.parse(value));
}
