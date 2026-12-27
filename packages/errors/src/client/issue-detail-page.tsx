import {
  Banner,
  Button,
  ButtonLink,
  Dialog,
  DialogClose,
  Field,
  State,
  toast,
} from "@shepherdjerred/console-ui";
import {
  RouterLink,
  trpcErrorCode,
  trpcErrorMessage,
} from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useRef, useState, type SyntheticEvent } from "react";
import {
  DEFAULT_RETENTION_MAX_EVENTS,
  TrackerTriageEffortSchema,
  TrackerTriageImpactSchema,
  TrackerTriageUrgencySchema,
  type CreateTrackerIssueInput,
  type IssueDetail,
  type IssueState,
} from "#shared/contract.ts";
import { issueTriage } from "./format.ts";
import { IssueDetailView } from "./issue-detail-view.tsx";
import { useInvalidateTriage, useTRPC } from "./trpc.ts";

/** An issue the reader may not see or that is gone: retrying cannot help. */
const UNAVAILABLE_CODES = new Set(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"]);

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
  return trpcErrorCode(error) === "NOT_FOUND" ? (
    <ButtonLink render={<RouterLink href="/issues" />}>
      Back to issues
    </ButtonLink>
  ) : undefined;
}

/** `/issues/$id`, or one of its events at `/issues/$id/events/$eventId`. */
export function IssueDetailPage({
  issueId,
  selectedEventId,
}: {
  readonly issueId: string;
  readonly selectedEventId?: string | undefined;
}): React.JSX.Element {
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();
  const invalidateTriage = useInvalidateTriage();

  const [trackerDialogOpen, setTrackerDialogOpen] = useState(false);
  const stateMutationSeqRef = useRef(0);

  const issueQuery = useQuery(
    trpc.issues.get.queryOptions(
      { id: issueId },
      {
        retry: (failureCount, error) =>
          !UNAVAILABLE_CODES.has(trpcErrorCode(error) ?? "") &&
          failureCount < 1,
      },
    ),
  );

  const eventsQuery = useQuery(
    trpc.issues.events.queryOptions({
      id: issueId,
      limit: DEFAULT_RETENTION_MAX_EVENTS,
    }),
  );

  const specificEventQuery = useQuery(
    trpc.events.get.queryOptions(
      selectedEventId === undefined ? skipToken : { id: selectedEventId },
    ),
  );

  const stateMutation = useMutation(trpc.issues.updateState.mutationOptions());
  const undoStateMutation = useMutation(
    trpc.issues.updateState.mutationOptions(),
  );

  const trackerMutation = useMutation(
    trpc.issues.createTrackerIssue.mutationOptions({
      onSuccess: async () => {
        setTrackerDialogOpen(false);
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: trpc.issues.get.queryKey({ id: issueId }),
          }),
          queryClient.invalidateQueries({
            queryKey: trpc.issues.list.pathKey(),
          }),
          queryClient.invalidateQueries({ queryKey: trpc.overview.pathKey() }),
        ]);
      },
    }),
  );

  const updateIssueState = (
    issue: IssueDetail,
    nextState: IssueState,
  ): void => {
    const issueQueryKey = trpc.issues.get.queryKey({ id: issueId });
    const previousIssue = issue;
    const forwardSeq = ++stateMutationSeqRef.current;

    queryClient.setQueryData<IssueDetail>(issueQueryKey, {
      ...issue,
      state: nextState,
    });

    const toastId = toast.undo(issueTriage.toastTitle(nextState, [issue]), {
      undo: () => {
        const undoSeq = ++stateMutationSeqRef.current;
        queryClient.setQueryData<IssueDetail>(issueQueryKey, previousIssue);
        undoStateMutation.mutate(
          {
            id: issueId,
            state: previousIssue.state,
            resolvedInRelease: previousIssue.resolvedInRelease,
          },
          {
            onSuccess: (restored) => {
              if (stateMutationSeqRef.current === undoSeq) {
                queryClient.setQueryData(issueQueryKey, restored);
              }
            },
            onError: (error) => {
              toast.error(
                trpcErrorMessage(error, "Unable to undo issue state change"),
              );
            },
            onSettled: () => {
              void queryClient.invalidateQueries({ queryKey: issueQueryKey });
              void invalidateTriage();
            },
          },
        );
      },
    });

    stateMutation.mutate(
      {
        id: issueId,
        state: nextState,
        expectedRevision: issue.revision,
      },
      {
        onSuccess: (updated) => {
          if (stateMutationSeqRef.current === forwardSeq) {
            queryClient.setQueryData(issueQueryKey, updated);
          }
          void invalidateTriage();
        },
        onError: (error) => {
          if (stateMutationSeqRef.current === forwardSeq) {
            queryClient.setQueryData<IssueDetail>(issueQueryKey, previousIssue);
          }
          toast.dismiss(toastId);
          toast.error(trpcErrorMessage(error, "Unable to update issue state"));
        },
      },
    );
  };

  const selectedEvent = Loaded.fromQuery(specificEventQuery);
  const events = Loaded.fromQuery(eventsQuery);
  return (
    <PageRead
      state={Loaded.fromQuery(issueQuery)}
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
              isMutating={
                stateMutation.isPending ||
                undoStateMutation.isPending ||
                trackerMutation.isPending
              }
              actionError={
                stateMutation.isError
                  ? trpcErrorMessage(
                      stateMutation.error,
                      "Unable to update issue state",
                    )
                  : null
              }
              onUpdateState={(nextState) => {
                updateIssueState(issue, nextState);
              }}
              onNavigateEvent={(href) => {
                void router.navigate({ href });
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
                trackerMutation.isError
                  ? trpcErrorMessage(
                      trackerMutation.error,
                      "Unable to create Tracker AI issue",
                    )
                  : null
              }
              onOpenChange={setTrackerDialogOpen}
              onSubmit={(input) => {
                trackerMutation.mutate({ id: issueId, ...input });
              }}
            />
          </>
        );
      }}
    </PageRead>
  );
}
