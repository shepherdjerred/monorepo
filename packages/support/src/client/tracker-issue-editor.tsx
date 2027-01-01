import { useState, type ReactNode, type SubmitEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Banner,
  Button,
  Dialog,
  Field,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { CaseDetail } from "@shepherdjerred/ops-model/support/contract.ts";
import {
  TrackerCreateFromSupportSchema,
  TrackerSearchInputSchema,
} from "@shepherdjerred/ops-model/support/tracker-issues.ts";
import type { CaseActions } from "./inbox-model.ts";
import { loadFailed, protectedResult } from "./inbox-data.ts";

type IssueEditorProps = {
  readonly record: Pick<CaseDetail, "id" | "revision">;
  readonly actions: CaseActions;
  readonly close: () => void;
};

const TrackerDraftSchema = TrackerCreateFromSupportSchema.pick({
  title: true,
  summary: true,
});
function TrackerSearchResults({
  scope,
  search,
  record,
  actions,
  close,
}: IssueEditorProps & { readonly scope: string; readonly search: string }) {
  const query = useQuery({
    queryKey: ["support", scope, "tracker-search", record.id, search],
    queryFn: ({ signal }) =>
      protectedResult(() => actions.searchTracker(search, signal)),
  });
  const selectIssue = (trackerId: string) => () => {
    actions.run({ action: "link", trackerId }, record.revision, close);
  };
  return (
    <LoadingBlock
      values={{ results: Loaded.fromQueryOutcome(query) }}
      fallback={<State kind="loading">Searching Tracker…</State>}
      renderError={([failure]) => (
        <State
          kind="error"
          action={
            <Button onClick={() => void query.refetch()}>Retry search</Button>
          }
        >
          {loadFailed(failure.error, "Tracker results")}
        </State>
      )}
    >
      {({ results }) => (
        <>
          {query.isError && (
            <Banner severity="warning" role="status">
              Showing the last available Tracker results. A refresh failed.
            </Banner>
          )}
          {results.items.length === 0 ? (
            <State kind="empty">No Tracker issues found.</State>
          ) : (
            <ul className="support-message-list" aria-label="Tracker results">
              {results.items.map((issue) => (
                <li key={issue.id} className="support-message">
                  <div className="support-row support-row-wrap">
                    <span>{issue.title}</span>
                    <Button
                      type="button"
                      disabled={actions.busy}
                      onClick={selectIssue(issue.id)}
                    >
                      Link {issue.id}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </LoadingBlock>
  );
}

function TrackerSearch(props: IssueEditorProps & { readonly scope: string }) {
  const [search, setSearch] = useState<string>();
  const [invalid, setInvalid] = useState(false);

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const query = new FormData(event.currentTarget).get("query");
    const parsed = TrackerSearchInputSchema.safeParse({ query });
    if (!parsed.success) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    props.actions.clearError();
    setSearch(parsed.data.query);
  }

  return (
    <search aria-label="Tracker issues" className="support-form">
      <form
        className="support-form"
        aria-label="Search Tracker issues"
        onSubmit={submit}
      >
        <Field
          label="Search Tracker"
          hint="Use an issue ID or a short title. Leave out customer details."
          error={invalid ? "Enter at least two characters." : undefined}
        >
          {(control) => (
            <input
              {...control}
              name="query"
              type="search"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              minLength={2}
              maxLength={120}
            />
          )}
        </Field>
        <div className="support-actions">
          <Button type="submit" disabled={props.actions.busy}>
            Search
          </Button>
        </div>
      </form>
      {search !== undefined && (
        <TrackerSearchResults {...props} search={search} />
      )}
    </search>
  );
}

function focusStep(heading: HTMLHeadingElement | null): void {
  heading?.focus();
}

function TrackerWorkEditor({ record, actions, close }: IssueEditorProps) {
  const [draft, setDraft] = useState({ title: "", summary: "" });
  const [confirming, setConfirming] = useState(false);
  const [invalid, setInvalid] = useState(false);

  function previewIssue(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const parsed = TrackerDraftSchema.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    );
    if (!parsed.success) {
      setInvalid(true);
      return;
    }
    setDraft(parsed.data);
    setInvalid(false);
    setConfirming(true);
  }

  if (confirming) {
    return (
      <form
        className="support-form"
        aria-label="Confirm Tracker issue"
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          actions.run(
            { action: "trackerCreate", ...draft },
            record.revision,
            close,
          );
        }}
      >
        <h3 ref={focusStep} tabIndex={-1}>
          Preview the Tracker issue
        </h3>
        <p>
          This issue will be created in the AI team and linked to {record.id}.
        </p>
        <div className="support-review-body">
          <strong>{draft.title}</strong>
          <p>{draft.summary}</p>
        </div>
        {actions.error !== undefined && (
          <State kind="error">{actions.error}</State>
        )}
        <div className="support-actions">
          <Button
            type="button"
            disabled={actions.busy}
            onClick={() => {
              actions.clearError();
              setConfirming(false);
            }}
          >
            Edit summary
          </Button>
          <Button type="submit" variant="primary" disabled={actions.busy}>
            {actions.busy ? "Creating issue…" : "Create and link issue"}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form
      className="support-form"
      aria-label="Tracker issue details"
      method="post"
      onSubmit={previewIssue}
    >
      <Field label="Issue title">
        {(control) => (
          <input
            {...control}
            name="title"
            defaultValue={draft.title}
            required
            maxLength={120}
          />
        )}
      </Field>
      <Field
        label="Engineering summary"
        hint="Keep customer names, conversation text, links, and attachments in Support."
      >
        {(control) => (
          <textarea
            {...control}
            name="summary"
            defaultValue={draft.summary}
            required
            rows={4}
            maxLength={1500}
          />
        )}
      </Field>
      {invalid && (
        <State kind="error">Enter a title and engineering summary.</State>
      )}
      <div className="support-actions">
        <Button type="button" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" variant="primary">
          Preview issue
        </Button>
      </div>
    </form>
  );
}

export function TrackerWorkDialog({
  mode,
  linkById,
  ...editor
}: IssueEditorProps & {
  readonly mode: "tracker" | "trackerCreate" | undefined;
  readonly scope: string;
  readonly linkById: ReactNode;
}) {
  return (
    <Dialog
      title={
        mode === "trackerCreate" ? "Create Tracker issue" : "Link Tracker issue"
      }
      open={mode !== undefined}
      closeDisabled={editor.actions.busy}
      onOpenChange={(open) => {
        if (!open) editor.close();
      }}
    >
      {mode === "tracker" && (
        <div className="support-form">
          <TrackerSearch {...editor} />
          {linkById}
        </div>
      )}
      {mode === "trackerCreate" && <TrackerWorkEditor {...editor} />}
    </Dialog>
  );
}
