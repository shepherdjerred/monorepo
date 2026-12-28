import { canonicalJson as canonicalJsonFromOpsModel } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";

export function canonicalJson(value: unknown): string {
  return canonicalJsonFromOpsModel(value);
}
