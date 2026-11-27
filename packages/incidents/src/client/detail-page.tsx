import { State } from "@shepherdjerred/console-ui";
import { Loaded, type LoadedMeta } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useParams } from "react-router";
import type { ActorInput, IncidentDetail } from "#shared/contract.ts";
import {
  actingActor,
  incidentDetailQuery,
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
} from "#client/detail-sections.tsx";
import { KIND_LABEL } from "#client/format.ts";
import { useIncidentStream, useNow } from "#client/live.ts";
import {
  ActingAs,
  IncidentsBackLink,
  IncidentsHeading,
  LiveStatus,
  Notice,
} from "#client/ui.tsx";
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
}: {
  readonly incident: IncidentDetail;
  readonly props: ActionProps;
  readonly notice: PageNotice | null;
}): React.JSX.Element {
  return (
    <div className="inc-detail">
      {notice === null ? null : (
        <Notice tone={notice.tone}>{notice.text}</Notice>
      )}
      <div className="inc-detail-grid">
        <div className="inc-detail-main">
          <CommandPanel {...props} />
          <IncidentFacts incident={incident} nowMs={props.nowMs} />
          <section className="inc-panel" aria-labelledby="inc-work-title">
            <h2
              className="ui-section-title inc-panel-title"
              id="inc-work-title"
            >
              Work the incident
            </h2>
            <StatusControl {...props} />
            <UpdateComposer {...props} />
          </section>
          <Timeline incident={incident} nowMs={props.nowMs} />
        </div>
        <div className="inc-detail-side">
          <SignalsTable incident={incident} nowMs={props.nowMs} />
          <AffectedList incident={incident} nowMs={props.nowMs} />
          <LinksList incident={incident}>
            <AddLinkForm {...props} />
          </LinksList>
        </div>
      </div>
    </div>
  );
}

function IncidentDetailContent({
  incident,
  viewer,
  errors,
}: {
  readonly incident: IncidentDetail;
  readonly viewer: ActorInput | null;
  readonly errors: LoadedMeta["errors"];
}): React.JSX.Element {
  const stream = useIncidentStream(incident.identifier);
  const nowMs = useNow();
  const run = useRunCommand();
  const [notice, setNotice] = useState<PageNotice | null>(null);
  const actor = actingActor(viewer);

  return (
    <>
      <IncidentsHeading
        eyebrow={`${KIND_LABEL[incident.kind]} · ${incident.identifier}`}
        title={incident.title}
        lead={<IncidentsBackLink />}
      >
        <LiveStatus snapshot={stream} />
        <ResolutionControls
          incident={incident}
          actor={actor}
          nowMs={nowMs}
          run={run}
          report={setNotice}
        />
      </IncidentsHeading>
      <div className="inc-body">
        <ActingAs viewer={viewer} actor={actor} />
        <IncidentRefreshWarning errors={errors} />
        <IncidentDetailView
          incident={incident}
          notice={notice}
          props={{ incident, actor, nowMs, run, report: setNotice }}
        />
      </div>
    </>
  );
}

export function IncidentDetailPage(): React.JSX.Element {
  const { ref = "" } = useParams();
  const detailQuery = useQuery(incidentDetailQuery(ref));
  const viewerQueryResult = useQuery(viewerQuery());
  const detail = Loaded.fromQueryOutcome(detailQuery);
  const viewer = Loaded.fromQueryOutcome(viewerQueryResult);
  const identifier = Loaded.getOrElse(detail, null)?.identifier ?? ref;

  function retry(): void {
    void detailQuery.refetch();
    void viewerQueryResult.refetch();
  }

  return (
    <main className="inc-page">
      <title>{`${identifier} · Incidents · Hub`}</title>
      <LoadingBlock
        values={{ detail, viewer }}
        fallback={
          <>
            <IncidentsHeading
              eyebrow="Incident"
              title={ref}
              lead={<IncidentsBackLink />}
            />
            <div className="inc-body">
              <State kind="loading">Loading {ref}…</State>
            </div>
          </>
        }
        renderError={([{ error }]) => (
          <>
            <IncidentsHeading
              eyebrow="Incident"
              title={ref}
              lead={<IncidentsBackLink />}
            />
            <div className="inc-body">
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
            </div>
          </>
        )}
      >
        {({ detail: incident, viewer: actor }, meta) => (
          <IncidentDetailContent
            key={`${incident.id}:${actor?.key ?? "anonymous"}`}
            incident={incident}
            viewer={actor}
            errors={meta.errors}
          />
        )}
      </LoadingBlock>
    </main>
  );
}
