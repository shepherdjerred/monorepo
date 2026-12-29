import { Section, State, ToastProvider } from "@shepherdjerred/console-ui";
import { useConsolePaletteNavigate } from "@shepherdjerred/console-client";
import { Loaded, type LoadedMeta } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, type ReactNode } from "react";
import type { ActorInput, IncidentDetail } from "#shared/contract.ts";
import type { BacklinksResult } from "#shared/mentions-contract.ts";
import {
  actingActor,
  incidentDetailQuery,
  incidentMentionsQuery,
  incidentsKeys,
  IncidentsApiError,
  runIncidentMutation,
  viewerQuery,
} from "#client/api.ts";
import {
  IncidentLoadError,
  IncidentRefreshWarning,
} from "#client/data-status.tsx";
import {
  AddLinkForm,
  ResolutionControls,
  StatusControl,
  UpdateComposer,
} from "#client/detail-actions.tsx";
import {
  CommandPanel,
  type ActionProps,
  type PageNotice,
  type RunCommand,
} from "#client/detail-command.tsx";
import {
  AffectedList,
  IncidentFacts,
  LinksList,
  SignalsTable,
  Timeline,
  type TrackerIssueHref,
} from "#client/detail-sections.tsx";
import { MentionedInSection } from "#client/mentioned-in.tsx";
import { useIncidentStream, useNow } from "#client/live.ts";
import { INCIDENTS_BASE_PATH } from "#client/paths.ts";
import {
  ActingAs,
  IncidentsBackLink,
  IncidentsHeading,
  LiveStatus,
  Notice,
} from "#client/ui.tsx";
import { IncidentShortcutHost } from "#client/war-room.tsx";
import "./incidents.css";

/** Every command refetches afterwards; a stale revision refetches before the error surfaces. */
function useRunCommand(): RunCommand {
  const queryClient = useQueryClient();
  return useCallback<RunCommand>(
    async (name, input) => {
      try {
        return await runIncidentMutation(queryClient, name, input);
      } catch (error: unknown) {
        if (
          error instanceof IncidentsApiError &&
          error.conflict?.code === "stale-revision"
        )
          await queryClient.invalidateQueries({ queryKey: incidentsKeys.all });
        throw error;
      } finally {
        void queryClient.invalidateQueries({ queryKey: incidentsKeys.all });
      }
    },
    [queryClient],
  );
}

export function IncidentDetailView({
  incident,
  props,
  notice,
  trackerIssueHref,
  mentions,
}: {
  readonly incident: IncidentDetail;
  readonly props: ActionProps;
  readonly trackerIssueHref?: TrackerIssueHref | undefined;
  readonly notice: PageNotice | null;
  readonly mentions?:
    | {
        readonly backlinks?: BacklinksResult | undefined;
        readonly loading?: boolean;
        readonly error?: string | null;
      }
    | undefined;
}): React.JSX.Element {
  return (
    <>
      {notice === null ? null : (
        <Notice tone={notice.tone}>{notice.text}</Notice>
      )}
      <CommandPanel {...props} />
      <IncidentFacts incident={incident} nowMs={props.nowMs} />
      <Section title="Work the incident">
        <StatusControl {...props} />
        <UpdateComposer {...props} />
      </Section>
      <SignalsTable incident={incident} nowMs={props.nowMs} />
      <div className="ui-columns">
        <AffectedList incident={incident} nowMs={props.nowMs} />
        <LinksList incident={incident} trackerIssueHref={trackerIssueHref}>
          <AddLinkForm {...props} />
        </LinksList>
      </div>
      {mentions === undefined ? null : <MentionedInSection {...mentions} />}
      <Timeline incident={incident} />
    </>
  );
}

/** What the host app adds to an incident's page; this package cannot import it. */
export type IncidentDetailHost = {
  readonly trackerIssueHref?: TrackerIssueHref;
  /** Buttons for the heading, able to link a Tracker issue they create. */
  readonly renderActions?: (tools: {
    readonly linkTrackerIssue: (issue: {
      readonly identifier: string;
      readonly title: string;
    }) => Promise<void>;
  }) => ReactNode;
};

/** `IncidentLinkInputSchema`'s limit; Tracker allows longer titles. */
const LINK_TITLE_MAX = 300;

function IncidentDetailContent({
  incident,
  viewer,
  errors,
  trackerIssueHref,
  renderActions,
}: IncidentDetailHost & {
  readonly incident: IncidentDetail;
  readonly viewer: ActorInput | null;
  readonly errors: LoadedMeta["errors"];
}): React.JSX.Element {
  const stream = useIncidentStream(incident.identifier);
  const nowMs = useNow();
  const run = useRunCommand();
  const [notice, setNotice] = useState<PageNotice | null>(null);
  const actor = actingActor(viewer);
  const mentionsQuery = useQuery(incidentMentionsQuery(incident.identifier));
  const mentionsLoaded = Loaded.fromQueryOutcome(mentionsQuery);
  const mentionsData = Loaded.getOrElse(mentionsLoaded, undefined);
  const mentionsError =
    mentionsLoaded.status === "error" || mentionsLoaded.status === "degraded"
      ? Loaded.messageOf(mentionsLoaded.errors[0].error)
      : null;

  return (
    <>
      <IncidentsHeading
        title={incident.title}
        meta={<ActingAs viewer={viewer} actor={actor} />}
        lead={<IncidentsBackLink />}
      >
        <LiveStatus snapshot={stream} />
        {renderActions?.({
          linkTrackerIssue: async ({ identifier, title }) => {
            await run("addLink", {
              actor,
              ref: incident.identifier,
              link: {
                kind: "tracker-issue",
                ref: identifier,
                title: title.slice(0, LINK_TITLE_MAX),
              },
            });
          },
        })}
        <ResolutionControls
          incident={incident}
          actor={actor}
          nowMs={nowMs}
          run={run}
          report={setNotice}
        />
      </IncidentsHeading>
      <IncidentRefreshWarning errors={errors} />
      <IncidentDetailView
        incident={incident}
        notice={notice}
        props={{ incident, actor, nowMs, run, report: setNotice }}
        trackerIssueHref={trackerIssueHref}
        mentions={{
          backlinks: mentionsData,
          loading: mentionsLoaded.status === "loading",
          error: mentionsError,
        }}
      />
    </>
  );
}

export function IncidentDetailPage({
  incidentRef: ref,
  ...host
}: IncidentDetailHost & {
  /** The `INC-N` path segment. */
  readonly incidentRef: string;
}): React.JSX.Element {
  const detailQuery = useQuery(incidentDetailQuery(ref));
  const viewerQueryResult = useQuery(viewerQuery());
  const detail = Loaded.fromQueryOutcome(detailQuery);
  const viewer = Loaded.fromQueryOutcome(viewerQueryResult);
  const identifier = Loaded.getOrElse(detail, null)?.identifier ?? ref;

  const navigate = useConsolePaletteNavigate();

  function retry(): void {
    void detailQuery.refetch();
    void viewerQueryResult.refetch();
  }

  return (
    <ToastProvider>
      <IncidentShortcutHost
        mode="detail"
        onDeclare={() => {
          navigate(`${INCIDENTS_BASE_PATH}/new`);
        }}
      />
      <main>
        <title>{`${identifier} · Incidents · Hub`}</title>
        <LoadingBlock
          values={{ detail, viewer }}
          fallback={
            <>
              <IncidentsHeading title={ref} lead={<IncidentsBackLink />} />
              <State kind="loading">Loading {ref}…</State>
            </>
          }
          renderError={([{ error }]) => (
            <>
              <IncidentsHeading title={ref} lead={<IncidentsBackLink />} />
              <IncidentLoadError
                message={
                  error instanceof IncidentsApiError &&
                  error.code === "NOT_FOUND"
                    ? `${ref} does not exist.`
                    : `${ref} is unavailable: ${Loaded.messageOf(error)}`
                }
                fetching={detail.fetching || viewer.fetching}
                retry={retry}
              />
            </>
          )}
        >
          {({ detail: incident, viewer: actor }, meta) => (
            <IncidentDetailContent
              key={`${incident.id}:${actor?.key ?? "anonymous"}`}
              incident={incident}
              viewer={actor}
              errors={meta.errors}
              {...host}
            />
          )}
        </LoadingBlock>
      </main>
    </ToastProvider>
  );
}
