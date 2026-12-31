import {
  entityRefPage,
  parseEntityRef,
  type EntityKind,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

const MONOREPO = "shepherdjerred/monorepo";
const EXPERIMENT_REF = /^EXP-(?<digits>[1-9]\d{0,14})$/iu;
const ERROR_REF = /^ERR-(?<digits>[1-9]\d{0,14})$/iu;
const GOLINK_REF = /^go\/(?<slug>[a-z0-9][\w/.-]*)$/iu;

export type EntityLinkKind =
  | EntityKind
  | "experiment"
  | "error-issue"
  | "golink";

export type ResolvedEntityLink = {
  readonly kind: EntityLinkKind;
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly incidentKind: "pr" | "tracker-issue" | "forum-thread" | "url";
  readonly incidentRef: string;
};

export type IncidentEntityLink = {
  readonly kind: "pr" | "tracker-issue" | "forum-thread" | "url";
  readonly ref: string;
  readonly url: string;
};

export type ExperimentEntityLink =
  | { readonly kind: "tracker"; readonly issue: string }
  | { readonly kind: "url"; readonly label: string; readonly url: string };

function resolveExtraEntityLink(trimmed: string): ResolvedEntityLink | null {
  const expDigits = EXPERIMENT_REF.exec(trimmed)?.groups?.["digits"];
  if (expDigits !== undefined) {
    const id = `EXP-${expDigits}`;
    return {
      kind: "experiment",
      id,
      label: id,
      url: `${APP_HOSTS.hub}/experiments/${id}`,
      incidentKind: "url",
      incidentRef: id,
    };
  }

  const errDigits = ERROR_REF.exec(trimmed)?.groups?.["digits"];
  if (errDigits !== undefined) {
    const id = `ERR-${errDigits}`;
    return {
      kind: "error-issue",
      id,
      label: id,
      url: `${APP_HOSTS.errors}/issues/${id}`,
      incidentKind: "url",
      incidentRef: id,
    };
  }

  const slug = GOLINK_REF.exec(trimmed)?.groups?.["slug"];
  if (slug !== undefined && !slug.includes("..") && !slug.endsWith("/")) {
    const id = `go/${slug}`;
    return {
      kind: "golink",
      id,
      label: id,
      url: `${APP_HOSTS.golink}/${slug}`,
      incidentKind: "url",
      incidentRef: id,
    };
  }

  return null;
}

/**
 * Resolves a canonical entity reference (`AI-123`, `SJ-42`, `INC-45`, `EXP-7`,
 * `ERR-9`, `SEC-3`, `FM-1125`, `PR-7895`, `MB-1216`, `MT-3`, `go/foo`) into its
 * canonical identifier, display label, browser URL, and Incident link fields.
 */
export function resolveEntityLink(raw: string): ResolvedEntityLink | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;

  const ref = parseEntityRef(trimmed);
  if (ref === null) return resolveExtraEntityLink(trimmed);

  const { url } = entityRefPage(ref);
  if (ref.kind === "pull-request") {
    const isMonorepo = ref.repo === MONOREPO;
    return {
      kind: ref.kind,
      id: ref.id,
      label: isMonorepo ? `PR #${String(ref.number)}` : ref.id,
      url,
      incidentKind: "pr",
      incidentRef: isMonorepo ? String(ref.number) : ref.id,
    };
  }

  const incidentKind =
    ref.kind === "tracker-issue" || ref.kind === "forum-thread"
      ? ref.kind
      : "url";
  return {
    kind: ref.kind,
    id: ref.id,
    label: ref.id,
    url,
    incidentKind,
    incidentRef: ref.id,
  };
}

/** Converts a canonical entity ref into an Incident `{ kind, ref, url }` link. */
export function entityRefToIncidentLink(
  raw: string,
): IncidentEntityLink | null {
  const resolved = resolveEntityLink(raw);
  if (resolved === null) return null;
  return {
    kind: resolved.incidentKind,
    ref: resolved.incidentRef,
    url: resolved.url,
  };
}

/**
 * Converts a canonical entity ref into an Experiment link payload: Tracker
 * issues become `{ kind: "tracker", issue }`, and all other entity refs become
 * `{ kind: "url", label, url }`.
 */
export function entityRefToExperimentLink(
  raw: string,
  labelOverride?: string,
): ExperimentEntityLink | null {
  const resolved = resolveEntityLink(raw);
  if (resolved === null) return null;
  if (resolved.kind === "tracker-issue") {
    return { kind: "tracker", issue: resolved.id };
  }
  const trimmedLabel = labelOverride?.trim();
  const label =
    trimmedLabel !== undefined && trimmedLabel !== ""
      ? trimmedLabel
      : resolved.label;
  return { kind: "url", label, url: resolved.url };
}
