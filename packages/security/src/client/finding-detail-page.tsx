/**
 * Finding detail page (`/security/$project/findings/$ref`).
 * Renders metadata, Markdown Description & Reproduction guide, linked
 * attack-surface points, inline status Select, Edit/Delete, and "Save as
 * Learning".
 */
import {
  BackLink,
  Banner,
  Button,
  Chip,
  DescriptionList,
  HeaderBar,
  RelativeTime,
  Section,
  Select,
  State,
} from "@shepherdjerred/console-ui";
import { routerHrefLink, RouterLink } from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BookOpenIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  FINDING_STATUSES,
  FindingStatusSchema,
  type FindingDetail,
  type FindingStatus,
} from "#shared/contract.ts";
import type { FindingMentionsResult } from "#shared/finding-ref.ts";
import { findingDetailQuery, runSecurityMutation } from "#client/api.ts";
import { ConfirmDeleteDialog } from "#client/dialogs/dialogs.tsx";
import { FindingFormDialog } from "#client/dialogs/finding-dialogs.tsx";
import { LearningFormDialog } from "#client/dialogs/secondary-dialogs.tsx";
import {
  FindingNotesEditor,
  FindingPointsTable,
  learningDraftFromFinding,
} from "#client/finding-detail-sections.tsx";
import {
  FindingMentionedInSection,
  useFindingMentions,
} from "#client/findings/finding-mentions.tsx";
import { actorLabel, FINDING_STATUS_LABEL } from "#client/format.ts";
import { SecurityShellOverlays } from "#client/layout.tsx";
import { useSecurityStream } from "#client/live.ts";
import {
  findingDetailPath,
  notesDrafts,
  projectFindingsPath,
  projectSurfacePath,
} from "#client/paths.ts";
import {
  CommitLink,
  errorMessage,
  FindingSeverityGlyph,
  FindingStatusChip,
  LiveStatus,
  MarkdownContent,
  ReproStatusChip,
  SecurityLoadError,
  SecurityRefreshWarning,
  TrackerIssueLink,
  useProjectAuditContext,
  useProjectRepoUrl,
} from "#client/ui.tsx";
import "./security.css";

export function FindingDetailView({
  finding,
  projectSlug,
  repoUrl,
  mentions,
  mentionsLoading = false,
  mentionsError = null,
  onStatusChange,
  statusPending,
  statusError,
  onSaveNotes,
  onOpenEdit,
  onOpenLearning,
  onOpenDelete,
}: {
  readonly finding: FindingDetail;
  readonly projectSlug: string;
  readonly repoUrl?: string | null | undefined;
  readonly mentions?: FindingMentionsResult | undefined;
  readonly mentionsLoading?: boolean;
  readonly mentionsError?: string | null;
  readonly onStatusChange: (status: FindingStatus) => void;
  readonly statusPending: boolean;
  readonly statusError: string | null;
  readonly onSaveNotes?: (notes: string) => Promise<void>;
  readonly onOpenEdit: () => void;
  readonly onOpenLearning: () => void;
  readonly onOpenDelete: () => void;
}): React.JSX.Element {
  const suggestLearning =
    finding.status === "false_positive" || finding.status === "accepted_risk";

  return (
    <>
      {statusError === null ? null : (
        <Banner severity="error" role="alert">
          {statusError}
        </Banner>
      )}
      {suggestLearning ? (
        <Banner
          severity="info"
          actions={
            <Button type="button" onClick={onOpenLearning}>
              <BookOpenIcon aria-hidden="true" />
              Save as learning
            </Button>
          }
        >
          This finding is marked {FINDING_STATUS_LABEL[finding.status]}. Save
          the rationale as a project learning so future scans do not re-flag it.
        </Banner>
      ) : null}

      <Section
        title="Overview"
        actions={
          <div className="sec-row-center">
            <FindingSeverityGlyph severity={finding.severity} />
            <FindingStatusChip status={finding.status} />
            <Select
              label="Change finding status"
              value={finding.status}
              disabled={statusPending}
              options={FINDING_STATUSES.map((status) => ({
                value: status,
                label: FINDING_STATUS_LABEL[status],
              }))}
              onValueChange={(next) => {
                onStatusChange(FindingStatusSchema.parse(next));
              }}
            />
            <Button type="button" onClick={onOpenLearning}>
              <BookOpenIcon aria-hidden="true" />
              Save as learning
            </Button>
            <Button type="button" onClick={onOpenEdit}>
              <PencilIcon aria-hidden="true" />
              Edit
            </Button>
            <Button type="button" variant="danger" onClick={onOpenDelete}>
              <Trash2Icon aria-hidden="true" />
              Delete
            </Button>
          </div>
        }
      >
        <DescriptionList
          label="Finding metadata"
          items={[
            { label: "Identifier", value: finding.identifier, mono: true },
            { label: "Project", value: finding.projectSlug },
            {
              label: "Submodule",
              value: finding.submoduleName ?? "Project-wide",
            },
            { label: "Category", value: <Chip>{finding.category}</Chip> },
            {
              label: "CWE",
              value: finding.cwe === null ? "—" : <Chip>{finding.cwe}</Chip>,
              mono: finding.cwe !== null,
            },
            {
              label: "Reproduction",
              value: <ReproStatusChip status={finding.reproductionStatus} />,
            },
            {
              label: "Commit",
              value: <CommitLink commit={finding.commit} repoUrl={repoUrl} />,
              mono: true,
            },
            {
              label: "Tracker issue",
              value: <TrackerIssueLink issueKey={finding.trackerIssueKey} />,
              mono: finding.trackerIssueKey !== null,
            },
            {
              label: "Created",
              value: (
                <>
                  <RelativeTime value={finding.createdAt} />
                  {finding.createdBy === null
                    ? null
                    : ` by ${actorLabel(finding.createdBy)}`}
                </>
              ),
            },
            {
              label: "Updated",
              value: (
                <>
                  <RelativeTime value={finding.updatedAt} />
                  {finding.updatedBy === null
                    ? null
                    : ` by ${actorLabel(finding.updatedBy)}`}
                </>
              ),
            },
            ...(finding.impact.trim() === ""
              ? []
              : [{ label: "Impact", value: finding.impact, wide: true }]),
          ]}
        />
      </Section>

      <Section title="Description">
        <div className="ui-section-body">
          <MarkdownContent
            content={finding.description}
            emptyText="No description recorded yet."
          />
        </div>
      </Section>

      <Section
        title="Reproduction guide"
        actions={<ReproStatusChip status={finding.reproductionStatus} />}
      >
        <div className="ui-section-body">
          <MarkdownContent
            content={finding.reproduction}
            emptyText="No reproduction guide recorded yet."
          />
        </div>
      </Section>

      {onSaveNotes === undefined ? (
        finding.notes.trim() === "" ? null : (
          <Section title="Notes">
            <div className="ui-section-body">
              <MarkdownContent content={finding.notes} />
            </div>
          </Section>
        )
      ) : (
        <Section title="Notes">
          <FindingNotesEditor
            key={finding.id}
            findingId={finding.id}
            savedNotes={finding.notes}
            onSaveNotes={onSaveNotes}
          />
        </Section>
      )}

      <Section
        title="Linked attack-surface points"
        count={finding.points.length}
      >
        <FindingPointsTable
          pointHref={(pointId) => projectSurfacePath(projectSlug, pointId)}
          findingIdentifier={finding.identifier}
          points={finding.points}
        />
      </Section>

      <FindingMentionedInSection
        result={mentions}
        loading={mentionsLoading}
        error={mentionsError}
      />
    </>
  );
}

export function FindingDetailPage({
  projectSlug,
  findingRef,
}: {
  readonly projectSlug: string;
  readonly findingRef: string;
}): React.JSX.Element {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [learningOpen, setLearningOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [statusPending, setStatusPending] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const query = useQuery(findingDetailQuery(findingRef));
  const finding = Loaded.fromQueryOutcome(query);
  const rawLoaded = Loaded.getOrElse(finding, null);
  const projectMismatch =
    rawLoaded !== null && rawLoaded.projectSlug !== projectSlug;
  const loaded = projectMismatch ? null : rawLoaded;

  const repoUrl = useProjectRepoUrl(projectSlug);

  const { submodules, points, actor } = useProjectAuditContext(projectSlug);
  const stream = useSecurityStream(projectSlug, loaded !== null);
  const { mentions, mentionsLoading, mentionsError } = useFindingMentions(
    loaded?.identifier ?? findingRef,
    loaded !== null,
  );

  const handleSaveNotes = async (notes: string): Promise<void> => {
    if (loaded === null) return;
    await runSecurityMutation(queryClient, "updateFinding", {
      actor,
      ref: loaded.identifier,
      notes,
    });
  };

  const handleStatusChange = async (nextStatus: FindingStatus) => {
    if (loaded === null || nextStatus === loaded.status) return;
    setStatusPending(true);
    setStatusError(null);
    try {
      await runSecurityMutation(queryClient, "updateFinding", {
        actor,
        ref: loaded.identifier,
        status: nextStatus,
      });
    } catch (error: unknown) {
      setStatusError(errorMessage(error));
    } finally {
      setStatusPending(false);
    }
  };

  return (
    <SecurityShellOverlays projectSlug={projectSlug}>
      <main>
        <title>
          {loaded === null
            ? `${findingRef} · Findings · Security · Hub`
            : `${loaded.identifier} ${loaded.title} · Security · Hub`}
        </title>
        <HeaderBar
          titleId="main-heading"
          lead={
            <BackLink
              href={projectFindingsPath(projectSlug)}
              label="Findings"
              renderLink={routerHrefLink}
            />
          }
          title={
            loaded === null ? (
              findingRef
            ) : (
              <>
                <span className="ui-mono ui-muted">{loaded.identifier}</span>{" "}
                {loaded.title}
              </>
            )
          }
          {...(loaded === null
            ? {}
            : { meta: <LiveStatus snapshot={stream} /> })}
        />
        <LoadingBlock
          values={{ finding }}
          fallback={<State kind="loading">Loading finding…</State>}
          renderError={(errors) => (
            <SecurityLoadError
              message={`Finding unavailable: ${Loaded.messageOf(errors[0].error)}`}
              fetching={finding.fetching}
              retry={() => {
                void query.refetch();
              }}
            />
          )}
        >
          {({ finding: detail }, meta) =>
            detail.projectSlug === projectSlug ? (
              <>
                <SecurityRefreshWarning errors={meta.errors} />
                <FindingDetailView
                  finding={detail}
                  projectSlug={projectSlug}
                  repoUrl={repoUrl}
                  mentions={mentions}
                  mentionsLoading={mentionsLoading}
                  mentionsError={mentionsError}
                  onStatusChange={(next) => {
                    void handleStatusChange(next);
                  }}
                  statusPending={statusPending}
                  statusError={statusError}
                  onSaveNotes={handleSaveNotes}
                  onOpenEdit={() => {
                    setEditOpen(true);
                  }}
                  onOpenLearning={() => {
                    setLearningOpen(true);
                  }}
                  onOpenDelete={() => {
                    setDeleteOpen(true);
                  }}
                />
              </>
            ) : (
              <State
                kind="error"
                action={
                  <RouterLink
                    href={findingDetailPath(
                      detail.projectSlug,
                      detail.identifier,
                    )}
                  >
                    Open in {detail.projectSlug}
                  </RouterLink>
                }
              >
                {`${detail.identifier} belongs to project "${detail.projectSlug}", not "${projectSlug}".`}
              </State>
            )
          }
        </LoadingBlock>

        {loaded === null ? null : (
          <>
            <FindingFormDialog
              open={editOpen}
              onOpenChange={setEditOpen}
              actor={actor}
              projectSlug={projectSlug}
              submodules={submodules}
              points={points}
              initial={loaded}
            />
            <LearningFormDialog
              open={learningOpen}
              onOpenChange={setLearningOpen}
              actor={actor}
              projectSlug={projectSlug}
              submodules={submodules}
              initial={learningDraftFromFinding(loaded)}
            />
            <ConfirmDeleteDialog
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              title={`Delete ${loaded.identifier}?`}
              description="This permanently removes the finding record."
              onConfirm={async () => {
                await runSecurityMutation(queryClient, "deleteFinding", {
                  actor,
                  ref: loaded.identifier,
                });
                notesDrafts.clear(notesDrafts.findingKey(loaded.id));
                void navigate({ href: projectFindingsPath(projectSlug) });
              }}
            />
          </>
        )}
      </main>
    </SecurityShellOverlays>
  );
}
