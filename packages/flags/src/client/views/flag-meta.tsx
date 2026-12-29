import {
  Chip,
  DescriptionList,
  RelativeTime,
  StatusGlyph,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import type { FlagsExceptionMetadata } from "@shepherdjerred/feature-flags/flags-wire.ts";
import {
  useFlagMetadata,
  type FlagMetadata,
} from "@shepherdjerred/flags/client/management-api.ts";
import { FlagsPolish } from "@shepherdjerred/flags/client/polish.tsx";
import { actorLabel, addedText } from "./history-model.ts";
import {
  EXCEPTION_STATUS_LABEL,
  exceptionSeverity,
  httpUrlOrUndefined,
  hubExperimentUrl,
  isOverdueException,
  trackerIssueUrl,
} from "./review-model.ts";

/** A deployment's flag descriptions by key, for the table and its search. */
export function descriptionsOf(
  flags: readonly FlagMetadata[] | undefined,
): ReadonlyMap<string, string> {
  return new Map(
    (flags ?? []).flatMap((flag) =>
      flag.purpose === undefined ? [] : [[flag.key, flag.purpose] as const],
    ),
  );
}

/** A deployment's declared default-off / targeted exception metadata by key. */
export function exceptionsOf(
  flags: readonly FlagMetadata[] | undefined,
): ReadonlyMap<string, FlagsExceptionMetadata> {
  return new Map(
    (flags ?? []).flatMap((flag) =>
      flag.exception === undefined ? [] : [[flag.key, flag.exception] as const],
    ),
  );
}

const INVENTORY_FACTS = [
  { name: "owner", label: "Owner" },
  { name: "namespace", label: "Namespace" },
  { name: "source", label: "Source" },
] as const;

function exceptionItems(exception: FlagsExceptionMetadata): DescriptionItem[] {
  const overdue = isOverdueException(exception);
  const label = EXCEPTION_STATUS_LABEL[exception.status];
  const items: DescriptionItem[] = [
    {
      label: "Lifecycle",
      value: (
        <span className="ui-chips">
          <Chip severity={exceptionSeverity(exception)}>{label}</Chip>
          {overdue ? <StatusGlyph severity="error" label="Overdue" /> : null}
        </span>
      ),
      wide: true,
    },
    {
      label: "Reason",
      value: <FlagsPolish.IssueLinkedText text={exception.reason} />,
      wide: true,
    },
  ];
  if (exception.whereToTest !== undefined) {
    const url = httpUrlOrUndefined(exception.whereToTest);
    items.push({
      label: "Where to test",
      value:
        url === undefined ? (
          exception.whereToTest
        ) : (
          <a href={url} target="_blank" rel="noreferrer">
            {exception.whereToTest}
          </a>
        ),
      wide: true,
    });
  }
  if (exception.enableWhen !== undefined) {
    items.push({
      label: "Enable when",
      value: <FlagsPolish.IssueLinkedText text={exception.enableWhen} />,
      wide: true,
    });
  }
  if (exception.issue !== undefined) {
    items.push({
      label: "Issue",
      value: (
        <Chip href={trackerIssueUrl(exception.issue)} external>
          {exception.issue}
        </Chip>
      ),
    });
  }
  if (exception.experimentId !== undefined) {
    items.push({
      label: "Experiment",
      value: (
        <Chip
          href={hubExperimentUrl(exception.experimentId)}
          external
          title={exception.experimentId}
        >
          {exception.experimentId}
        </Chip>
      ),
      mono: true,
    });
  }
  if (exception.reviewBy !== undefined) {
    items.push({
      label: "Review by",
      value: overdue ? `${exception.reviewBy} (overdue)` : exception.reviewBy,
      mono: true,
      ...(overdue ? { severity: "error" as const } : {}),
    });
  }
  return items;
}

/**
 * The inventory's facts about a flag (read-only: they are edited in
 * `managed-flag-inventory.json`): its description, owner, namespace and
 * source, lifecycle exception metadata, and when it was added and last changed.
 */
function inventoryItems(
  meta: FlagMetadata,
  auditStartedAt: string,
): DescriptionItem[] {
  const items: DescriptionItem[] = [];
  if (meta.purpose !== undefined) {
    items.push({
      label: "Description",
      value: <FlagsPolish.IssueLinkedText text={meta.purpose} />,
      wide: true,
    });
  }
  if (meta.exception !== undefined) {
    items.push(...exceptionItems(meta.exception));
  }
  if (!meta.declared) {
    items.push({
      label: "Inventory",
      value: "Not declared in the inventory",
      severity: "warning",
      wide: true,
    });
  }
  for (const { name, label } of INVENTORY_FACTS) {
    const value = meta[name];
    if (value !== undefined) items.push({ label, value, mono: true });
  }
  items.push({ label: "Added", value: addedText(meta, auditStartedAt) });
  if (meta.lastChangedAt !== null && meta.lastChangedBy !== null) {
    items.push({
      label: "Last changed",
      value: (
        <>
          <RelativeTime value={meta.lastChangedAt} /> by{" "}
          {actorLabel(meta.lastChangedBy)}
        </>
      ),
    });
  }
  return items;
}

/**
 * A flag's facts as a description list: its kind and revision, then what the
 * inventory says. While the metadata loads, or when it fails, only the
 * editor's own facts show (and the failure is stated).
 */
export function FlagFacts({
  catalog,
  stage,
  flagKey,
  kind,
  revision,
}: {
  readonly catalog: string;
  readonly stage: string;
  readonly flagKey: string;
  readonly kind: string;
  readonly revision: number;
}): React.JSX.Element {
  const metadata = useFlagMetadata(catalog, stage);
  const own: DescriptionItem[] = [
    { label: "Kind", value: kind },
    { label: "Revision", value: String(revision), mono: true },
  ];
  const data = metadata.data;
  const meta = data?.flags.find((flag) => flag.key === flagKey);
  const inventory =
    data === undefined || meta === undefined
      ? []
      : inventoryItems(meta, data.auditStartedAt);
  const failure = metadata.isError
    ? [
        {
          label: "Inventory",
          value: `Description and dates unavailable: ${metadata.error.message}`,
          severity: "warning" as const,
          wide: true,
        },
      ]
    : [];
  return (
    <DescriptionList
      label="Flag details"
      layout="rail"
      items={[...own, ...inventory, ...failure]}
    />
  );
}
