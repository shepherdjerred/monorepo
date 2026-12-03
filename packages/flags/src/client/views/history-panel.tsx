import { Fragment, useId, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import {
  Button,
  Chip,
  ExactTime,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import {
  useFlagHistory,
  type HistoryEntry,
} from "@shepherdjerred/flags/client/management-api.ts";
import {
  FlagsReadFailure,
  FlagsRefreshNotice,
} from "@shepherdjerred/flags/client/query-state.tsx";
import { FlagDiff } from "./flag-diff.tsx";
import {
  ACTION_LABEL,
  actorLabel,
  actorTitle,
  bodyText,
  formatInstant,
  restoreCheck,
} from "./history-model.ts";

/** What the editor lends the timeline so an old version can become the draft. */
export type RestoreTarget = {
  /** The value stored at the editor's revision. */
  readonly stored: FlagValue;
  readonly onRestore: (flag: FlagValue) => void;
};

function RestoreAction({
  entry,
  restore,
}: {
  readonly entry: HistoryEntry;
  readonly restore: RestoreTarget;
}): React.JSX.Element {
  const hintId = useId();
  const [restored, setRestored] = useState(false);
  const check = restoreCheck(entry, restore.stored);
  return (
    <div className="fl-history-restore" data-restore="">
      <Button
        type="button"
        disabled={!check.ok}
        title={check.ok ? undefined : check.reason}
        aria-describedby={check.ok ? undefined : hintId}
        onClick={() => {
          if (!check.ok) return;
          restore.onRestore(check.flag);
          setRestored(true);
        }}
      >
        Restore this version
      </Button>
      {check.ok ? (
        restored ? (
          <span role="status" className="ui-muted">
            Loaded into the draft. Review save to write it.
          </span>
        ) : null
      ) : (
        <span id={hintId} className="ui-muted">
          {check.reason}
        </span>
      )}
    </div>
  );
}

/** One recorded change: its row, and below it the diff while it is open. */
function Entry({
  entry,
  restore,
}: {
  readonly entry: HistoryEntry;
  readonly restore: RestoreTarget | undefined;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <Fragment>
      <tr data-action={entry.action}>
        <th scope="row">
          <button
            type="button"
            className="ui-twist"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            aria-label={`${ACTION_LABEL[entry.action]} at revision ${String(entry.revisionAfter)}: ${open ? "hide" : "show"} changes`}
            onClick={() => {
              setOpen(!open);
            }}
          >
            <Chevron aria-hidden="true" />
          </button>
          <Chip {...(entry.action === "retire" ? { severity: "error" } : {})}>
            {ACTION_LABEL[entry.action]}
          </Chip>
        </th>
        <td className="ui-mono" title={actorTitle(entry.actor)}>
          {actorLabel(entry.actor)}
        </td>
        <td>
          <ExactTime value={entry.at} year />
        </td>
        <td className="ui-num">rev {entry.revisionAfter}</td>
      </tr>
      {open ? (
        <tr id={bodyId} className="ui-table-child">
          <td colSpan={4} className="fl-history-body" data-wrap="">
            <FlagDiff
              left={bodyText(entry.before)}
              right={bodyText(entry.after)}
              leftLabel="Before"
              rightLabel="After"
            />
            {restore === undefined || entry.action === "retire" ? null : (
              <RestoreAction entry={entry} restore={restore} />
            )}
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}

/**
 * A key's recorded changes, newest first, each expandable to its before/after
 * diff. With `restore`, a create or update can be loaded into the editor's
 * draft; the archive shows the same timeline read-only.
 */
export function HistoryPanel({
  catalog,
  stage,
  flagKey,
  restore,
}: {
  readonly catalog: string;
  readonly stage: string;
  readonly flagKey: string;
  readonly restore?: RestoreTarget | undefined;
}): React.JSX.Element {
  const history = useFlagHistory(catalog, stage, flagKey);
  return (
    <Section title="History" headingLevel={3}>
      <LoadingBlock
        values={{ history: Loaded.fromQuery(history) }}
        fallback={<State kind="loading">Loading history…</State>}
        renderError={(errors) => (
          <FlagsReadFailure
            label="History failed to load."
            errors={errors}
            onRetry={() => {
              void history.refetch();
            }}
          />
        )}
      >
        {({ history: data }, meta) => {
          const entries = data.pages.flatMap((page) => page.entries);
          const startedAt = data.pages[0]?.auditStartedAt;
          return (
            <>
              {meta.errors.length > 0 && <FlagsRefreshNotice />}
              {entries.length === 0 ? (
                <State kind="empty">
                  {startedAt === undefined
                    ? "No recorded changes."
                    : `No recorded changes since ${formatInstant(startedAt)}.`}
                </State>
              ) : (
                <div
                  className="ui-table-scroll"
                  role="region"
                  tabIndex={0}
                  aria-label="History"
                >
                  <table className="ui-table">
                    <thead>
                      <tr>
                        <th scope="col">Change</th>
                        <th scope="col">By</th>
                        <th scope="col">When</th>
                        <th scope="col" className="ui-num">
                          Revision
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((entry) => (
                        <Entry key={entry.id} entry={entry} restore={restore} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {history.hasNextPage ? (
                <div className="ui-section-foot">
                  <Button
                    type="button"
                    disabled={history.isFetchingNextPage}
                    onClick={() => {
                      void history.fetchNextPage();
                    }}
                  >
                    {history.isFetchingNextPage ? "Loading…" : "Load older"}
                  </Button>
                </div>
              ) : null}
            </>
          );
        }}
      </LoadingBlock>
    </Section>
  );
}
