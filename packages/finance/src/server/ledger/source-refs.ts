/** Where a ledger row came from. Every source that reported it keeps its id. */

import type { Prisma } from "#generated/prisma/client.ts";
import { asJsonRecord } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import { z } from "zod";

const JsonObjectSchema = z.record(z.string(), z.json());
const SourceIdsSchema = z.record(z.string(), z.string());

function stringField(refs: Readonly<Record<string, unknown>>, key: string) {
  const value = refs[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Ids by source, including rows written before `sources` existed. */
export function sourceIdsOf(
  externalRefs: unknown,
): Readonly<Record<string, string>> {
  const refs = asJsonRecord(externalRefs);
  const ids: Record<string, string> = {};
  const monarchId = stringField(refs, "monarchId");
  if (monarchId !== undefined) ids["monarch"] = monarchId;
  const walletFeedId = stringField(refs, "walletFeedId");
  if (walletFeedId !== undefined) ids["walletfeed"] = walletFeedId;
  const connector = stringField(refs, "adapterKey");
  const externalId = stringField(refs, "externalId");
  if (connector !== undefined && externalId !== undefined) {
    ids[connector] = externalId;
  }
  const sources = SourceIdsSchema.safeParse(refs["sources"]);
  return sources.success ? { ...ids, ...sources.data } : ids;
}

/** Adds to a row's references; nothing already known is dropped. */
export function mergeRefs(
  externalRefs: unknown,
  patch: Prisma.InputJsonObject,
  source?: { readonly key: string; readonly id: string },
): Prisma.InputJsonObject {
  const current = JsonObjectSchema.parse(externalRefs ?? {});
  return {
    ...current,
    ...patch,
    ...(source === undefined
      ? {}
      : {
          sources: { ...sourceIdsOf(externalRefs), [source.key]: source.id },
        }),
  };
}
