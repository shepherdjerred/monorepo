import type { Filter } from "../../protocol/generated.ts";
import { inferDeleteOrRestoreAction } from "../audit-diff.ts";
import { applyFilterUpdate, queryStoredEntries } from "./in-memory-helpers.ts";
import {
  getOwnedInMemoryItem,
  type InMemorySecondaryCtx,
} from "./in-memory-secondary.ts";
import { recordInMemoryMutation } from "./in-memory-tokens-audit.ts";
import type {
  CreateFilterInput,
  ListFiltersFilter,
  UpdateFilterInput,
} from "../types.ts";

export function createInMemoryFilter(
  ctx: InMemorySecondaryCtx,
  data: CreateFilterInput,
): Filter {
  const id = data.id ?? crypto.randomUUID();
  const now = ctx.clock.now();
  const created: Filter = {
    id,
    user_id: data.userId,
    name: data.name,
    query: data.query,
    color: data.color ?? "charcoal",
    item_order: data.itemOrder ?? 0,
    is_favorite: data.isFavorite ?? false,
    is_deleted: false,
  };
  const syncSeq = ctx.nextSyncSeq(data.userId);
  ctx.filters.set(id, {
    value: created,
    userId: data.userId,
    updatedAt: now,
    syncSeq,
  });
  const cloned = structuredClone(created);
  recordInMemoryMutation(ctx.mutationEvents, ctx.clock, {
    userId: data.userId,
    syncSeq,
    entityType: "filter",
    entityId: id,
    action: ctx.audit?.actionHint ?? "create",
    audit: ctx.audit,
    before: null,
    after: cloned,
    onCommit: ctx.onCommit,
  });
  return cloned;
}

export function updateInMemoryFilter(
  ctx: InMemorySecondaryCtx,
  id: string,
  userId: string,
  data: UpdateFilterInput,
): Filter | null {
  return ctx.mutateWithAudit({
    map: ctx.filters,
    id,
    userId,
    entityType: "filter",
    resolveAction: (before, after) =>
      inferDeleteOrRestoreAction(
        before.is_deleted,
        after.is_deleted,
        ctx.audit?.actionHint,
      ),
    mutate: (flt) => {
      applyFilterUpdate(flt, data);
    },
  });
}

export function getInMemoryFilter(
  ctx: InMemorySecondaryCtx,
  id: string,
  userId?: string,
): Filter | null {
  return getOwnedInMemoryItem(ctx.filters, id, userId);
}

export function listInMemoryFilters(
  ctx: InMemorySecondaryCtx,
  filter: ListFiltersFilter,
): Filter[] {
  return queryStoredEntries(ctx.filters, filter, {
    compare: (a, b) => a.item_order - b.item_order,
  });
}
