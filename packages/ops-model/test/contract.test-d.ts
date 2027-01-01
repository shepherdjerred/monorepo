/**
 * Compile-time contract type pins for `@shepherdjerred/ops-model`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/ops-model`
 * (`tsrs --noEmit`). Pins severity, entity reference discriminated unions,
 * and facet/Renovate Zod schema contracts.
 */

import { assertType, expectTypeOf } from "vitest";
import type { z } from "zod";
import {
  ENTITY_PREFIXES,
  parseEntityLink,
  parseEntityRef,
  type EntityKind,
  type EntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import type {
  FACET_KEYS,
  FacetKey,
  FacetKeySchema,
  RenovateHighlight,
  RenovateHighlightSchema,
  RenovateImpactLevel,
  RenovateImpactLevelSchema,
  RenovateLink,
  RenovateLinkSchema,
  RenovateUpdateState,
  RenovateUpdateStateSchema,
  RenovateUpdateType,
  RenovateUpdateTypeSchema,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  isAttention,
  severityFromCount,
  severityRank,
  worstSeverity,
  type SEVERITIES,
  type Severity,
  type SeveritySchema,
} from "@shepherdjerred/ops-model/severity.ts";

declare function inspectUnknown(value: unknown): void;

export function assertSeverityAndEntityRefContracts(): void {
  expectTypeOf<Severity>().toEqualTypeOf<
    "ok" | "info" | "unknown" | "warning" | "error"
  >();
  expectTypeOf<z.infer<typeof SeveritySchema>>().toEqualTypeOf<Severity>();
  expectTypeOf<(typeof SEVERITIES)[number]>().toEqualTypeOf<Severity>();
  expectTypeOf(severityRank).returns.toEqualTypeOf<number>();
  expectTypeOf(worstSeverity).returns.toEqualTypeOf<Severity>();
  expectTypeOf(severityFromCount).returns.toEqualTypeOf<Severity>();
  expectTypeOf(isAttention).returns.toEqualTypeOf<boolean>();

  expectTypeOf<EntityKind>().toEqualTypeOf<
    | "tracker-issue"
    | "forum-thread"
    | "incident"
    | "merge-batch"
    | "merge-train"
    | "security-finding"
    | "pull-request"
  >();
  expectTypeOf(ENTITY_PREFIXES).toEqualTypeOf<
    ReadonlyMap<string, EntityKind>
  >();
  expectTypeOf(parseEntityRef).returns.toEqualTypeOf<EntityRef | null>();
  expectTypeOf(parseEntityLink).returns.toEqualTypeOf<EntityRef | null>();
  expectTypeOf<
    Extract<EntityRef, { kind: "pull-request" }>["repo"]
  >().toEqualTypeOf<string>();
}

export function assertFacetContracts(): void {
  // Output FacetKey is strictly the canonical active facet key union.
  expectTypeOf<FacetKey>().toEqualTypeOf<(typeof FACET_KEYS)[number]>();
  expectTypeOf<z.output<typeof FacetKeySchema>>().toEqualTypeOf<FacetKey>();
  expectTypeOf<
    z.infer<typeof RenovateUpdateStateSchema>
  >().toEqualTypeOf<RenovateUpdateState>();
  expectTypeOf<
    z.infer<typeof RenovateImpactLevelSchema>
  >().toEqualTypeOf<RenovateImpactLevel>();
  expectTypeOf<
    z.infer<typeof RenovateUpdateTypeSchema>
  >().toEqualTypeOf<RenovateUpdateType>();
  expectTypeOf<
    z.infer<typeof RenovateHighlightSchema>
  >().toEqualTypeOf<RenovateHighlight>();
  expectTypeOf<
    z.infer<typeof RenovateLinkSchema>
  >().toEqualTypeOf<RenovateLink>();
}

export function assertExhaustiveEntityRef(ref: EntityRef): string {
  switch (ref.kind) {
    case "pull-request":
      return `${ref.repo}#${String(ref.number)}`;
    case "tracker-issue":
    case "forum-thread":
    case "incident":
    case "merge-batch":
    case "merge-train":
    case "security-finding":
      return ref.id;
    default: {
      const exhaustive: never = ref;
      return exhaustive;
    }
  }
}

export function assertInvalidOpsModelInputsRejected(
  issueRef: Extract<EntityRef, { kind: "tracker-issue" }>,
): void {
  // @ts-expect-error — Severity rejects "critical"
  severityRank("critical");

  // @ts-expect-error — severityFromCount requires both warning and error thresholds
  severityFromCount(3, { warning: 1 });

  // @ts-expect-error — FacetKey rejects unknown facet keys
  assertType<FacetKey>("unknown-facet");

  // @ts-expect-error — non-PR EntityRef does not carry a repo field
  inspectUnknown(issueRef.repo);

  // @ts-expect-error — pull-request EntityRef requires repo
  assertType<EntityRef>({ kind: "pull-request", id: "PR-1", number: 1 });

  // @ts-expect-error — RenovateImpactLevel rejects "critical"
  assertType<RenovateImpactLevel>("critical");
}
