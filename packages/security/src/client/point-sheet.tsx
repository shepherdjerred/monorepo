/**
 * Point Inspector side Sheet for the Attack Surface Map:
 * status updates, editable notes, connections, linked findings, edit & delete.
 */
import {
  Button,
  Chip,
  DescriptionList,
  Field,
  RelativeTime,
  Sheet,
  State,
  Textarea,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  POINT_STATUSES,
  type ActorInput,
  type PointStatus,
  type SecurityPointDetail,
  type SecurityPointSummary,
} from "#shared/contract.ts";
import { pointDetailQuery, runSecurityMutation } from "#client/api.ts";
import { ConfirmDeleteDialog } from "#client/dialogs/dialogs.tsx";
import { FindingFormDialog } from "#client/dialogs/finding-dialogs.tsx";
import {
  actorLabel,
  formatPointLocation,
  laneLabel,
  POINT_STATUS_LABEL,
  shortCommit,
} from "#client/format.ts";
import { findingDetailPath } from "#client/paths.ts";
import { PointConnectionsSection } from "#client/point-connections.tsx";
import { PointFormDialog } from "#client/dialogs/point-dialog.tsx";
import {
  errorMessage,
  FindingSeverityGlyph,
  FindingStatusChip,
  MarkdownContent,
  PointStatusChip,
  SecurityLoadError,
  SecurityRefreshWarning,
} from "#client/ui.tsx";

function PointInspectorBody({
  point,
  actor,
  projectSlug,
  allPoints,
  submodules,
  onSelectPoint,
  onDeleted,
}: {
  readonly point: SecurityPointDetail;
  readonly actor: ActorInput;
  readonly projectSlug: string;
  readonly allPoints: readonly SecurityPointSummary[];
  readonly submodules: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
  readonly onSelectPoint: (id: string) => void;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const serverCommit = point.verifiedCommit ?? "";
  const [commitDraft, setCommitDraft] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState<string | null>(null);
  const commit = commitDraft ?? serverCommit;
  const notes = notesDraft ?? point.notes;
  const [savingStatus, setSavingStatus] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [logFindingOpen, setLogFindingOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const saving = savingStatus || savingNotes;

  const updatePoint = async (patch: {
    readonly status?: PointStatus;
    readonly verifiedCommit?: string | null;
    readonly notes?: string;
  }) => {
    setActionError(null);
    await runSecurityMutation(queryClient, "upsertPoints", {
      actor,
      projectSlug,
      points: [
        {
          submoduleSlug: point.submoduleSlug,
          key: point.key,
          lane: point.lane,
          title: point.title,
          description: point.description,
          filePath: point.filePath,
          symbol: point.symbol,
          lineStart: point.lineStart,
          lineEnd: point.lineEnd,
          status: patch.status ?? point.status,
          verifiedCommit:
            patch.verifiedCommit === undefined
              ? point.verifiedCommit
              : patch.verifiedCommit,
          notes: patch.notes ?? point.notes,
        },
      ],
    });
  };

  const handleStatusChange = async (status: PointStatus) => {
    if (saving) return;
    setSavingStatus(true);
    try {
      const trimmedCommit = commit.trim();
      await updatePoint({
        status,
        verifiedCommit: trimmedCommit === "" ? null : trimmedCommit,
      });
      setCommitDraft(null);
    } catch (error: unknown) {
      setActionError(errorMessage(error));
    } finally {
      setSavingStatus(false);
    }
  };

  const handleSaveNotes = async () => {
    if (saving) return;
    setSavingNotes(true);
    try {
      await updatePoint({ notes });
      setNotesDraft(null);
    } catch (error: unknown) {
      setActionError(errorMessage(error));
    } finally {
      setSavingNotes(false);
    }
  };

  const location = formatPointLocation(
    point.filePath,
    point.symbol,
    point.lineStart,
    point.lineEnd,
  );

  return (
    <div className="sec-stack">
      <div className="ui-chips">
        <Chip>{point.submoduleName}</Chip>
        <Chip>{laneLabel(point.lane)}</Chip>
        <PointStatusChip status={point.status} />
      </div>

      <DescriptionList
        layout="rail"
        items={[
          { label: "Location", value: location, mono: true },
          {
            label: "Verified commit",
            value: shortCommit(point.verifiedCommit) ?? "—",
            mono: true,
          },
          {
            label: "Last verified",
            value:
              point.verifiedAt === null ? (
                "Never"
              ) : (
                <>
                  <RelativeTime value={point.verifiedAt} />
                  {point.verifiedBy === null
                    ? null
                    : ` by ${actorLabel(point.verifiedBy)}`}
                </>
              ),
          },
        ]}
      />

      {point.description.trim() === "" ? null : (
        <div className="sec-inspector-section">
          <div className="sec-inspector-heading">Description</div>
          <MarkdownContent content={point.description} />
        </div>
      )}

      <div className="sec-inspector-section">
        <div className="sec-inspector-heading">Verification status</div>
        <Field label="Commit SHA (optional)">
          {(control) => (
            <input
              {...control}
              value={commit}
              onChange={(event) => {
                setCommitDraft(event.currentTarget.value);
              }}
              placeholder="Current verified commit"
            />
          )}
        </Field>
        <div className="sec-row-center">
          {POINT_STATUSES.map((status) => (
            <Button
              key={status}
              type="button"
              aria-pressed={point.status === status}
              disabled={saving}
              onClick={() => {
                void handleStatusChange(status);
              }}
            >
              {POINT_STATUS_LABEL[status]}
            </Button>
          ))}
        </div>
      </div>

      <div className="sec-inspector-section">
        <div className="sec-inspector-heading">Audit notes</div>
        <Field label="Notes">
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              value={notes}
              onChange={(event) => {
                setNotesDraft(event.currentTarget.value);
              }}
              placeholder="Evidence, assumptions, or follow-up checks"
            />
          )}
        </Field>
        <div className="sec-row-center">
          <Button
            type="button"
            variant="primary"
            disabled={saving || notes === point.notes}
            onClick={() => {
              void handleSaveNotes();
            }}
          >
            {savingNotes ? "Saving…" : "Save notes"}
          </Button>
        </div>
      </div>

      <PointConnectionsSection
        point={point}
        actor={actor}
        projectSlug={projectSlug}
        allPoints={allPoints}
        onSelectPoint={onSelectPoint}
        onError={setActionError}
      />

      <div className="sec-inspector-section">
        <div className="sec-inspector-heading">
          <span>Linked findings ({String(point.findings.length)})</span>
          <Button
            type="button"
            onClick={() => {
              setLogFindingOpen(true);
            }}
          >
            <PlusIcon aria-hidden="true" />
            Log finding
          </Button>
        </div>
        {point.findings.length === 0 ? (
          <p className="ui-muted">No findings linked to this point.</p>
        ) : (
          <ul className="sec-list">
            {point.findings.map((finding) => (
              <li key={finding.id} className="sec-list-item">
                <div className="sec-list-main">
                  <RouterLink
                    className="sec-link"
                    href={findingDetailPath(projectSlug, finding.identifier)}
                  >
                    <span className="ui-mono">{finding.identifier}</span>{" "}
                    {finding.title}
                  </RouterLink>
                  <div className="sec-finding-meta">
                    <FindingSeverityGlyph severity={finding.severity} />
                    <FindingStatusChip status={finding.status} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {actionError === null ? null : (
        <p className="ui-field-error" role="alert">
          {actionError}
        </p>
      )}

      <div className="sec-inspector-section">
        <div className="sec-row-center">
          <Button
            type="button"
            onClick={() => {
              setEditOpen(true);
            }}
          >
            <PencilIcon aria-hidden="true" />
            Edit point
          </Button>
          <Button
            type="button"
            variant="danger"
            onClick={() => {
              setDeleteOpen(true);
            }}
          >
            <Trash2Icon aria-hidden="true" />
            Delete point
          </Button>
        </div>
      </div>

      <PointFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        actor={actor}
        projectSlug={projectSlug}
        submodules={submodules}
        initial={point}
      />
      <FindingFormDialog
        open={logFindingOpen}
        onOpenChange={setLogFindingOpen}
        actor={actor}
        projectSlug={projectSlug}
        submodules={submodules}
        points={allPoints}
        defaults={{ submoduleSlug: point.submoduleSlug, pointIds: [point.id] }}
      />
      <ConfirmDeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${point.title}?`}
        description="This removes the mapped point and its connections. Linked findings remain intact."
        onConfirm={async () => {
          await runSecurityMutation(queryClient, "deletePoint", {
            actor,
            id: point.id,
          });
          onDeleted();
        }}
      />
    </div>
  );
}

export function PointInspectorSheet({
  pointId,
  onClose,
  onSelectPoint,
  actor,
  projectSlug,
  allPoints,
  submodules,
}: {
  readonly pointId: string | null;
  readonly onClose: () => void;
  readonly onSelectPoint: (id: string) => void;
  readonly actor: ActorInput;
  readonly projectSlug: string;
  readonly allPoints: readonly SecurityPointSummary[];
  readonly submodules: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
}): React.JSX.Element {
  const query = useQuery({
    ...pointDetailQuery(pointId ?? "00000000-0000-0000-0000-000000000000"),
    enabled: pointId !== null,
  });
  const detail = Loaded.fromQueryOutcome(query);
  const loadedPoint = Loaded.getOrElse(detail, null);

  return (
    <Sheet
      open={pointId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      side="right"
      size="lg"
      title={loadedPoint?.title ?? "Attack-surface point"}
    >
      {pointId === null ? null : (
        <LoadingBlock
          values={{ detail }}
          fallback={<State kind="loading">Loading point details…</State>}
          renderError={(errors) => (
            <SecurityLoadError
              message={`Could not load point: ${Loaded.messageOf(errors[0].error)}`}
              fetching={detail.fetching}
              retry={() => {
                void query.refetch();
              }}
            />
          )}
        >
          {({ detail: point }, meta) => (
            <>
              <SecurityRefreshWarning errors={meta.errors} />
              <PointInspectorBody
                key={point.id}
                point={point}
                actor={actor}
                projectSlug={projectSlug}
                allPoints={allPoints}
                submodules={submodules}
                onSelectPoint={onSelectPoint}
                onDeleted={onClose}
              />
            </>
          )}
        </LoadingBlock>
      )}
    </Sheet>
  );
}
