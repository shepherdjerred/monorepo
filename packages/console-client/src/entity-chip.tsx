import { Chip } from "@shepherdjerred/console-ui/components/chip.tsx";
import { ICONS } from "@shepherdjerred/console-ui/icons.ts";
import type { Severity } from "@shepherdjerred/console-ui/tokens.ts";
import {
  entityRefPage,
  parseEntityRef,
  type EntityKind,
  type EntityRef,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import type { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { RouterLink } from "./navigation.tsx";

export type ConsoleAppId = keyof typeof APP_HOSTS;

type EntityKindMeta = {
  readonly label: string;
  readonly severity: Severity;
};

const ENTITY_KIND_META: Readonly<Record<EntityKind, EntityKindMeta>> = {
  "tracker-issue": { label: "Issue", severity: "info" },
  "forum-thread": { label: "Forum", severity: "info" },
  incident: { label: "Incident", severity: "error" },
  "security-finding": { label: "Security", severity: "warning" },
  "merge-batch": { label: "Merge batch", severity: "ok" },
  "merge-train": { label: "Merge train", severity: "ok" },
  "pull-request": { label: "Pull request", severity: "ok" },
};

const MONOREPO = "shepherdjerred/monorepo";
const External = ICONS.external;

function formatEntityLabel(ref: EntityRef): string {
  if (ref.kind === "pull-request" && ref.repo === MONOREPO) {
    return `PR #${String(ref.number)}`;
  }
  return ref.id;
}

export type EntityChipProps = {
  /** Canonical entity reference string (`AI-123`, `INC-45`, `PR #12`) or parsed `EntityRef`. */
  readonly refId: string | EntityRef;
  /** Optional display label override; defaults to the canonical ref id (or `PR #N` for monorepo PRs). */
  readonly label?: string;
  /**
   * Current console app id (e.g. `"tracker"`, `"hub"`). When the target entity
   * belongs to the same app, renders an in-app `RouterLink`; otherwise opens the
   * canonical URL in a new tab.
   */
  readonly currentApp?: ConsoleAppId;
  /** Optional tooltip override. */
  readonly title?: string;
  /** Prepend the human-readable entity kind label before the ref id. @default false */
  readonly showKind?: boolean;
  /** Render as a link when the ref parses to a known entity page. @default true */
  readonly interactive?: boolean;
};

/**
 * Compact badge/link for a canonical entity reference (`AI-123`, `FM-12`,
 * `INC-45`, `MB-1050`, `SEC-12`, `PR #6923`), styled with console-ui chip
 * severity tokens and resolved via `@shepherdjerred/ops-model/entity-refs.ts`.
 */
export function EntityChip({
  refId,
  label,
  currentApp,
  title,
  showKind = false,
  interactive = true,
}: EntityChipProps): React.JSX.Element {
  const parsed = typeof refId === "string" ? parseEntityRef(refId) : refId;
  if (parsed === null) {
    const fallback = label ?? (typeof refId === "string" ? refId : "");
    return (
      <Chip severity="unknown" {...(title === undefined ? {} : { title })}>
        {fallback}
      </Chip>
    );
  }

  const meta = ENTITY_KIND_META[parsed.kind];
  const display = label ?? formatEntityLabel(parsed);
  const resolvedTitle = title ?? `${meta.label} ${display}`;
  const content = showKind ? `${meta.label} ${display}` : display;

  if (!interactive) {
    return (
      <Chip severity={meta.severity} title={resolvedTitle}>
        {content}
      </Chip>
    );
  }

  const page = entityRefPage(parsed);
  if (currentApp !== undefined && page.app === currentApp) {
    return (
      <RouterLink
        className="ui-chip"
        data-kind="tag"
        data-sev={meta.severity}
        data-entity-kind={parsed.kind}
        href={page.path}
        title={resolvedTitle}
      >
        {content}
      </RouterLink>
    );
  }

  return (
    <a
      className="ui-chip"
      data-kind="tag"
      data-sev={meta.severity}
      data-entity-kind={parsed.kind}
      href={page.url}
      title={resolvedTitle}
      target="_blank"
      rel="noreferrer"
    >
      {content}
      <External aria-hidden="true" />
    </a>
  );
}
