/**
 * Sub-sections of the Finding detail page: inline Notes editor with
 * `sessionStorage` draft persistence and the Linked Attack-Surface Points
 * DataTable.
 */
import {
  Banner,
  Button,
  Chip,
  DataTable,
  Field,
  Textarea,
  toast,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { useMemo, useState } from "react";
import type { FindingDetail } from "#shared/contract.ts";
import type { LearningInitialValues } from "#client/dialogs/secondary-dialogs.tsx";
import {
  FINDING_STATUS_LABEL,
  formatPointLocation,
  laneLabel,
} from "#client/format.ts";
import { errorMessage, PointStatusChip, useNotesDraft } from "#client/ui.tsx";

export function learningDraftFromFinding(
  finding: FindingDetail,
): LearningInitialValues {
  const statusTag =
    finding.status === "false_positive"
      ? "false-positive"
      : finding.status === "accepted_risk"
        ? "accepted-risk"
        : finding.category;
  const bodyLines = [
    `Derived from **${finding.identifier}** (${FINDING_STATUS_LABEL[finding.status]}).`,
    "",
    finding.description.trim() === ""
      ? finding.impact
      : finding.description.trim(),
  ];
  return {
    submoduleSlug: finding.submoduleSlug,
    title: `${finding.identifier}: ${finding.title}`,
    body: bodyLines.join("\n"),
    tags: [statusTag, finding.category].filter(
      (tag, index, list) => tag.length > 0 && list.indexOf(tag) === index,
    ),
  };
}

export function AuditNotesSection({
  notes,
  saving,
  savingNotes,
  onSave,
}: {
  readonly notes: ReturnType<typeof useNotesDraft>;
  readonly saving: boolean;
  readonly savingNotes: boolean;
  readonly onSave: () => void;
}): React.JSX.Element {
  return (
    <div className="sec-inspector-section">
      <div className="sec-inspector-heading">Audit notes</div>
      <Field
        label="Notes"
        {...(notes.dirty
          ? { hint: "Draft saved locally until you click Save notes." }
          : {})}
      >
        {(control) => (
          <Textarea
            {...control}
            rows={3}
            value={notes.value}
            onChange={(event) => {
              notes.onChange(event.currentTarget.value);
            }}
            placeholder="Evidence, assumptions, or follow-up checks"
          />
        )}
      </Field>
      <div className="sec-row-center">
        <Button
          type="button"
          variant="primary"
          disabled={saving || !notes.dirty}
          onClick={onSave}
        >
          {savingNotes ? "Saving…" : "Save notes"}
        </Button>
        {notes.dirty ? (
          <Button type="button" disabled={saving} onClick={notes.reset}>
            Discard draft
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type LinkedPointRow = {
  readonly id: string;
  readonly title: string;
  readonly submoduleName: string;
  readonly lane: Parameters<typeof laneLabel>[0];
  readonly status: Parameters<typeof PointStatusChip>[0]["status"];
  readonly filePath: string;
  readonly symbol: string | null;
  readonly lineStart: number | null;
  readonly lineEnd: number | null;
};

export function FindingNotesEditor({
  findingId,
  savedNotes,
  onSaveNotes,
}: {
  readonly findingId: string;
  readonly savedNotes: string;
  readonly onSaveNotes: (notes: string) => Promise<void>;
}): React.JSX.Element {
  const notes = useNotesDraft("finding", findingId, savedNotes);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSaveNotes(notes.value);
      notes.reset();
      toast.notify("Finding notes saved");
    } catch (error: unknown) {
      setSaveError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ui-section-body sec-stack">
      {saveError === null ? null : (
        <Banner severity="error" role="alert">
          {saveError}
        </Banner>
      )}
      <Field
        label="Notes (Markdown)"
        {...(notes.dirty
          ? { hint: "Draft saved locally until you click Save notes." }
          : {})}
      >
        {(control) => (
          <Textarea
            {...control}
            rows={4}
            value={notes.value}
            onChange={(event) => {
              notes.onChange(event.currentTarget.value);
            }}
            placeholder="Triage notes, remediation progress, or verification evidence"
          />
        )}
      </Field>
      <div className="sec-row-center">
        <Button
          type="button"
          variant="primary"
          disabled={saving || !notes.dirty}
          onClick={() => {
            void handleSave();
          }}
        >
          {saving ? "Saving…" : "Save notes"}
        </Button>
        {notes.dirty ? (
          <Button type="button" disabled={saving} onClick={notes.reset}>
            Discard draft
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function FindingPointsTable({
  pointHref,
  findingIdentifier,
  points,
}: {
  readonly pointHref: (pointId: string) => string;
  readonly findingIdentifier: string;
  readonly points: readonly LinkedPointRow[];
}): React.JSX.Element {
  const columns: readonly DataTableColumn<LinkedPointRow>[] = useMemo(
    () => [
      {
        key: "point",
        header: "Point",
        isRowHeader: true,
        fill: true,
        sortValue: (point) => point.title,
        exportValue: (point) => point.title,
        render: (point) => (
          <RouterLink className="ui-row-link" href={pointHref(point.id)}>
            {point.title}
          </RouterLink>
        ),
      },
      {
        key: "submodule",
        header: "Submodule",
        sortValue: (point) => point.submoduleName,
        render: (point) => point.submoduleName,
      },
      {
        key: "lane",
        header: "Lane",
        sortValue: (point) => point.lane,
        exportValue: (point) => laneLabel(point.lane),
        render: (point) => <Chip>{laneLabel(point.lane)}</Chip>,
      },
      {
        key: "status",
        header: "Status",
        sortValue: (point) => point.status,
        render: (point) => <PointStatusChip status={point.status} />,
      },
      {
        key: "location",
        header: "Location",
        sortValue: (point) => point.filePath,
        exportValue: (point) =>
          formatPointLocation(
            point.filePath,
            point.symbol,
            point.lineStart,
            point.lineEnd,
          ),
        render: (point) => (
          <span className="ui-mono ui-muted">
            {formatPointLocation(
              point.filePath,
              point.symbol,
              point.lineStart,
              point.lineEnd,
            )}
          </span>
        ),
      },
    ],
    [pointHref],
  );

  return (
    <DataTable
      caption="Linked attack-surface points"
      hideCaption
      rows={points}
      rowKey={(point) => point.id}
      rowLabel={(point) => point.title}
      columns={columns}
      keyboardNavigation
      exportFilename={`security-${findingIdentifier.toLowerCase()}-points`}
      stack
      emptyMessage="No attack-surface points linked to this finding."
    />
  );
}
