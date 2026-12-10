import {
  Banner,
  Button,
  ButtonLink,
  Dialog,
  DialogClose,
  Field,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { Link, useParams } from "react-router";
import {
  TrackerTriageEffortSchema,
  TrackerTriageImpactSchema,
  TrackerTriageUrgencySchema,
  type CreateTrackerIssueInput,
  type IssueDetail,
  type UpdateIssueStateInput,
} from "#shared/contract.ts";
import {
  ErrorsApiError,
  createTrackerIssue,
  fetchEventDetail,
  fetchIssueDetail,
  fetchIssueEvents,
  queryKeys,
  updateIssueState,
} from "./api.ts";
import { IssueDetailView } from "./issue-detail-view.tsx";

const FORM_ID = "create-tracker-issue-form";

function CreateTrackerIssueDialog({
  open,
  defaultTitle,
  isSubmitting,
  errorMessage,
  onOpenChange,
  onSubmit,
}: {
  readonly open: boolean;
  readonly defaultTitle: string;
  readonly isSubmitting: boolean;
  readonly errorMessage: string | null;
  readonly onOpenChange: (next: boolean) => void;
  readonly onSubmit: (input: CreateTrackerIssueInput) => void;
}): React.JSX.Element {
  const [title, setTitle] = useState(defaultTitle);
  const [urgency, setUrgency] =
    useState<CreateTrackerIssueInput["urgency"]>("medium");
  const [impact, setImpact] =
    useState<CreateTrackerIssueInput["impact"]>("medium");
  const [effort, setEffort] = useState<CreateTrackerIssueInput["effort"]>("s");

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    onSubmit({
      ...(trimmedTitle.length > 0 ? { title: trimmedTitle } : {}),
      urgency,
      impact,
      effort,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create Tracker AI Issue"
      description="Files a linked issue in Tracker team AI with stacktrace context."
      actions={
        <>
          <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
          <Button
            type="submit"
            form={FORM_ID}
            variant="primary"
            disabled={isSubmitting}
          >
            {isSubmitting ? "Creating…" : "Create AI Issue"}
          </Button>
        </>
      }
    >
      {errorMessage === null ? null : (
        <Banner severity="error" role="alert">
          {errorMessage}
        </Banner>
      )}
      <form id={FORM_ID} className="er-form" onSubmit={handleSubmit}>
        <Field label="Title">
          {(control) => (
            <input
              {...control}
              type="text"
              value={title}
              maxLength={300}
              onChange={(event) => {
                setTitle(event.currentTarget.value);
              }}
            />
          )}
        </Field>
        <div className="er-form-row">
          <Field label="Urgency">
            {(control) => (
              <select
                {...control}
                value={urgency}
                onChange={(event) => {
                  const parsed = TrackerTriageUrgencySchema.safeParse(
                    event.currentTarget.value,
                  );
                  if (parsed.success) {
                    setUrgency(parsed.data);
                  }
                }}
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            )}
          </Field>
          <Field label="Impact">
            {(control) => (
              <select
                {...control}
                value={impact}
                onChange={(event) => {
                  const parsed = TrackerTriageImpactSchema.safeParse(
                    event.currentTarget.value,
                  );
                  if (parsed.success) {
                    setImpact(parsed.data);
                  }
                }}
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            )}
          </Field>
          <Field label="Effort">
            {(control) => (
              <select
                {...control}
                value={effort}
                onChange={(event) => {
                  const parsed = TrackerTriageEffortSchema.safeParse(
                    event.currentTarget.value,
                  );
                  if (parsed.success) {
                    setEffort(parsed.data);
                  }
                }}
              >
                <option value="xs">XS</option>
                <option value="s">S</option>
                <option value="m">M</option>
                <option value="l">L</option>
                <option value="xl">XL</option>
              </select>
            )}
          </Field>
        </div>
      </form>
    </Dialog>
  );
}

function recoverIssueError(error: unknown): React.JSX.Element | undefined {
  return error instanceof ErrorsApiError && error.status === 404 ? (
    <ButtonLink render={<Link to="/issues" />}>Back to issues</ButtonLink>
  ) : undefined;
}

export function IssueDetailPage(): React.JSX.Element {
  const params = useParams();
  const issueId = params["id"] ?? "";
  const selectedEventId = params["eventId"];
  const queryClient = useQueryClient();

  const [trackerDialogOpen, setTrackerDialogOpen] = useState(false);

  const issueQuery = useQuery({
    queryKey: queryKeys.issue(issueId),
    queryFn: async ({ signal }): Promise<QueryOutcome<IssueDetail>> => {
      try {
        return { kind: "data", value: await fetchIssueDetail(issueId, signal) };
      } catch (error) {
        if (
          error instanceof ErrorsApiError &&
          [401, 403, 404].includes(error.status)
        ) {
          return { kind: "unavailable", error };
        }
        throw error;
      }
    },
    enabled: issueId.length > 0,
  });

  const eventsQuery = useQuery({
    queryKey: queryKeys.issueEvents(issueId),
    queryFn: ({ signal }) => fetchIssueEvents(issueId, { limit: 50 }, signal),
    enabled: issueId.length > 0,
  });

  const specificEventQuery = useQuery({
    queryKey: queryKeys.event(selectedEventId ?? ""),
    queryFn: ({ signal }) => fetchEventDetail(selectedEventId ?? "", signal),
    enabled: selectedEventId !== undefined && selectedEventId.length > 0,
  });

  const stateMutation = useMutation({
    mutationFn: (input: UpdateIssueStateInput) =>
      updateIssueState(issueId, input),
    onSuccess: async (updated) => {
      queryClient.setQueryData<QueryOutcome<IssueDetail>>(
        queryKeys.issue(issueId),
        (current) =>
          current?.kind === "unavailable"
            ? current
            : { kind: "data", value: updated },
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.issuesRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects }),
      ]);
    },
  });

  const trackerMutation = useMutation({
    mutationFn: (input: CreateTrackerIssueInput) =>
      createTrackerIssue(issueId, input),
    onSuccess: async () => {
      setTrackerDialogOpen(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.issue(issueId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.issuesRoot }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
      ]);
    },
  });

  const selectedEvent = Loaded.fromQuery(specificEventQuery);
  const events = Loaded.fromQuery(eventsQuery);
  return (
    <PageRead
      state={Loaded.fromQueryOutcome(issueQuery)}
      title="Issue"
      loading="Loading issue…"
      retry={() => {
        void issueQuery.refetch();
      }}
      recover={recoverIssueError}
    >
      {(issue) => {
        const activeEvent =
          selectedEventId === undefined
            ? issue.latestEvent
            : Loaded.getOrElse(selectedEvent, null);
        const defaultTrackerTitle =
          issue.value.length > 0 ? `${issue.type}: ${issue.value}` : issue.type;

        return (
          <>
            {selectedEventId !== undefined &&
              selectedEvent.status === "loading" && (
                <State kind="loading">Loading selected event…</State>
              )}
            {selectedEventId !== undefined &&
              selectedEvent.status === "error" && (
                <Banner severity="error" role="alert">
                  {Loaded.messageOf(selectedEvent.errors[0].error)}
                </Banner>
              )}
            <IssueDetailView
              issue={issue}
              activeEvent={activeEvent}
              events={Loaded.getOrElse(events, null)?.items ?? []}
              isMutating={stateMutation.isPending || trackerMutation.isPending}
              actionError={
                stateMutation.isError ? stateMutation.error.message : null
              }
              onUpdateState={(nextState) => {
                stateMutation.mutate({
                  state: nextState,
                  expectedRevision: issue.revision,
                });
              }}
              onOpenCreateTrackerDialog={() => {
                setTrackerDialogOpen(true);
              }}
            />
            <CreateTrackerIssueDialog
              key={`${issue.id}-${String(trackerDialogOpen)}`}
              open={trackerDialogOpen}
              defaultTitle={defaultTrackerTitle}
              isSubmitting={trackerMutation.isPending}
              errorMessage={
                trackerMutation.isError ? trackerMutation.error.message : null
              }
              onOpenChange={setTrackerDialogOpen}
              onSubmit={(input) => {
                trackerMutation.mutate(input);
              }}
            />
          </>
        );
      }}
    </PageRead>
  );
}
