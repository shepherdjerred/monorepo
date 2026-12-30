import {
  Banner,
  Button,
  Dialog,
  buildCrossOriginHref,
} from "@shepherdjerred/console-ui";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpLink } from "@trpc/client";
import { useId, useRef, useState } from "react";

import type { TrackerIssue } from "./contract.ts";
import { CreatedIssue, useIssueLink } from "./created-issue.tsx";
import type { HubTrackerRouter } from "./server.ts";
import {
  closeQuickCreateIssue,
  holdQuickCreateOpen,
  useQuickCreateIssueState,
  type QuickCreateDraft,
} from "./store.ts";

export const PRIORITY_OPTIONS = [
  { value: 0, label: "No priority" },
  { value: 1, label: "Urgent" },
  { value: 2, label: "High" },
  { value: 3, label: "Medium" },
  { value: 4, label: "Low" },
] as const;

export const trackerTrpcClient = createTRPCClient({
  router: routerType<HubTrackerRouter>(),
  links: [
    httpLink({
      url: "/api/tracker/trpc",
    }),
  ],
});

/** Opens an issue in Tracker; `returnTo` is the Hub path its back link uses. */
export function trackerIssueHref(
  issue: Pick<TrackerIssue, "identifier">,
  returnTo = "/",
): string {
  return buildCrossOriginHref({
    targetHost: APP_HOSTS.tracker,
    path: `/issues/${encodeURIComponent(issue.identifier)}`,
    fromAppId: "hub",
    returnTo,
  });
}

function SeverityLevelSelect({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <div>
      <label className="trk-field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="trk-input"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="high">High</option>
        <option value="medium">Medium</option>
        <option value="low">Low</option>
      </select>
    </div>
  );
}

/** Why creating failed, or that it is still running. */
function CreateStatus({
  error,
  isPending,
}: {
  readonly error: { readonly message: string } | null;
  readonly isPending: boolean;
}): React.JSX.Element | null {
  if (isPending) {
    return (
      <Banner severity="info" role="status">
        Creating…
      </Banner>
    );
  }
  return error === null ? null : (
    <Banner severity="error" role="alert">
      {error.message}
    </Banner>
  );
}

function QuickCreateIssueBody({
  draft,
}: {
  readonly draft: QuickCreateDraft;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const titleRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const titleErrorId = useId();
  const teamId = useId();
  const priorityId = useId();
  const urgencyId = useId();
  const impactId = useId();
  const effortId = useId();
  const descId = useId();

  const [teamKey, setTeamKey] = useState<"SJ" | "AI">(draft.teamKey ?? "AI");
  const [title, setTitle] = useState(draft.title ?? "");
  const [description, setDescription] = useState(draft.description ?? "");
  const [priority, setPriority] = useState<number>(2);
  const [urgency, setUrgency] = useState<string>(draft.urgency ?? "medium");
  const [impact, setImpact] = useState<string>(draft.impact ?? "medium");
  const [effort, setEffort] = useState<string>(draft.effort ?? "s");
  const [titleTouched, setTitleTouched] = useState(false);
  const [createdIssue, setCreatedIssue] = useState<TrackerIssue | null>(null);
  const { link, linkIssue } = useIssueLink(draft.onCreated);

  const createMutation = useMutation({
    mutationFn: () =>
      holdQuickCreateOpen(
        trackerTrpcClient.issues.create.mutate({
          teamKey,
          title: title.trim(),
          description,
          priority,
          urgency:
            urgency === "high" || urgency === "medium" || urgency === "low"
              ? urgency
              : undefined,
          impact:
            impact === "high" || impact === "medium" || impact === "low"
              ? impact
              : undefined,
          effort:
            effort === "xs" ||
            effort === "s" ||
            effort === "m" ||
            effort === "l" ||
            effort === "xl"
              ? effort
              : undefined,
          labels: draft.labels === undefined ? [] : [...draft.labels],
        }),
        "Hub did not answer in time. Look for the issue in Tracker before you try again.",
      ),
    onSuccess: (issue) => {
      setCreatedIssue(issue);
      linkIssue(issue);
      void queryClient.invalidateQueries({ queryKey: ["tracker-triage"] });
    },
  });

  const titleInvalid = titleTouched && title.trim() === "";

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setTitleTouched(true);
    if (title.trim() === "") {
      titleRef.current?.focus();
      return;
    }
    createMutation.mutate();
  };

  if (createdIssue === null) {
    return (
      <form className="trk-form" onSubmit={handleSubmit} noValidate>
        <p className="trk-form-note">Fields marked * are required.</p>
        <CreateStatus {...createMutation} />
        <div>
          <label className="trk-field-label" htmlFor={titleId}>
            Title <span aria-hidden="true">*</span>
          </label>
          <input
            ref={titleRef}
            id={titleId}
            className="trk-input"
            type="text"
            required
            autoFocus
            value={title}
            aria-invalid={titleInvalid ? "true" : "false"}
            aria-describedby={titleInvalid ? titleErrorId : undefined}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
            onBlur={() => {
              setTitleTouched(true);
            }}
            placeholder="Summarize the issue or action needed"
          />
          {titleInvalid ? (
            <p id={titleErrorId} className="trk-field-error">
              Error: Title is required.
            </p>
          ) : null}
        </div>
        <div className="trk-form-grid">
          <div>
            <label className="trk-field-label" htmlFor={teamId}>
              Team
            </label>
            <select
              id={teamId}
              className="trk-input"
              value={teamKey}
              onChange={(event) => {
                setTeamKey(event.target.value === "SJ" ? "SJ" : "AI");
              }}
            >
              <option value="AI">AI · Agent Improvements</option>
              <option value="SJ">SJ · Personal / Human</option>
            </select>
          </div>
          <div>
            <label className="trk-field-label" htmlFor={priorityId}>
              Priority
            </label>
            <select
              id={priorityId}
              className="trk-input"
              value={String(priority)}
              onChange={(event) => {
                setPriority(Number(event.target.value));
              }}
            >
              {PRIORITY_OPTIONS.map((opt) => (
                <option key={opt.value} value={String(opt.value)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <SeverityLevelSelect
            id={urgencyId}
            label="Urgency"
            value={urgency}
            onChange={setUrgency}
          />
          <SeverityLevelSelect
            id={impactId}
            label="Impact"
            value={impact}
            onChange={setImpact}
          />
          <div>
            <label className="trk-field-label" htmlFor={effortId}>
              Effort
            </label>
            <select
              id={effortId}
              className="trk-input"
              value={effort}
              onChange={(event) => {
                setEffort(event.target.value);
              }}
            >
              <option value="xs">XS</option>
              <option value="s">S</option>
              <option value="m">M</option>
              <option value="l">L</option>
              <option value="xl">XL</option>
            </select>
          </div>
        </div>
        <div>
          <label className="trk-field-label" htmlFor={descId}>
            Description
          </label>
          <textarea
            id={descId}
            className="trk-textarea"
            rows={4}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
            placeholder="Context, evidence, or follow-up steps (Markdown supported)"
          />
        </div>
        <div className="trk-form-actions">
          <Button
            type="button"
            disabled={createMutation.isPending}
            onClick={() => {
              closeQuickCreateIssue();
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={createMutation.isPending}
          >
            {createMutation.isPending ? "Creating…" : "Create issue"}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <CreatedIssue
      issue={createdIssue}
      href={trackerIssueHref(createdIssue)}
      contextLabel={draft.contextLabel}
      link={link}
      onRetryLink={() => {
        linkIssue(createdIssue);
      }}
    />
  );
}

/**
 * Global Quick Create Issue dialog triggered from ⌘K (`c` / "Create Tracker
 * issue") or from Home, Alert detail, Incident detail, and Service detail.
 */
export function QuickCreateIssueDialog(): React.JSX.Element {
  const { open, session, draft, busy } = useQuickCreateIssueState();
  return (
    <Dialog
      title="Create Tracker issue"
      description={
        draft.contextLabel === undefined
          ? "Create a new issue directly in Tracker via Hub's verified operator session."
          : `Linked context: ${draft.contextLabel}`
      }
      open={open}
      closeDisabled={busy}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeQuickCreateIssue();
      }}
      size="md"
    >
      {open ? <QuickCreateIssueBody key={session} draft={draft} /> : null}
    </Dialog>
  );
}
