import { Chip } from "@shepherdjerred/console-ui";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import type {
  RenovateDeprecation,
  RenovateRecentMerged,
} from "@shepherdjerred/ops-model/facets.ts";
import { ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";

import { age } from "#client/time.ts";
import type { DataTableColumn } from "@shepherdjerred/console-ui";

export const UPDATE_TYPES = [
  "major",
  "minor",
  "patch",
  "digest",
  "pin",
  "unknown",
] as const;
export const TYPE_SEVERITY: Record<string, Severity | undefined> = {
  major: "error",
  minor: "warning",
  patch: "ok",
  digest: "info",
};
function col<T>(
  key: string,
  header: string,
  render: (row: T) => ReactNode,
  sortValue?: (row: T) => string | number | null | undefined,
): DataTableColumn<T> {
  return { key, header, render, sortValue };
}

export function ExtLink(p: {
  readonly href: string;
  readonly className?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <a
      className={p.className ?? "eng-ext-link"}
      href={p.href}
      target="_blank"
      rel="noreferrer"
    >
      {p.children}
      <ExternalLinkIcon aria-hidden="true" />
    </a>
  );
}

export const DEPRECATION_COLUMNS: readonly DataTableColumn<RenovateDeprecation>[] =
  [
    col(
      "current",
      "Deprecated package",
      (d) => <code>{d.current}</code>,
      (d) => d.current,
    ),
    col(
      "replacement",
      "Replacement",
      (d) => (d.replacement === null ? "None" : <code>{d.replacement}</code>),
      (d) => d.replacement,
    ),
    col("notes", "Notes", (d) => d.notes ?? "—"),
  ];

export const MERGED_COLUMNS: readonly DataTableColumn<RenovateRecentMerged>[] =
  [
    col(
      "number",
      "PR",
      (r) => <ExtLink href={r.url}>{`#${String(r.number)}`}</ExtLink>,
      (r) => r.number,
    ),
    col(
      "title",
      "Title",
      (r) => r.title,
      (r) => r.title,
    ),
    col(
      "branch",
      "Branch",
      (r) =>
        r.branch === undefined ? (
          "—"
        ) : (
          <Chip>
            <code className="ui-mono">{r.branch}</code>
          </Chip>
        ),
      (r) => r.branch ?? null,
    ),
    {
      ...col(
        "mergedAt",
        "Merged",
        (r) => <time dateTime={r.mergedAt}>{age(r.mergedAt)}</time>,
        (r) => r.mergedAt,
      ),
      align: "right",
    },
  ];
