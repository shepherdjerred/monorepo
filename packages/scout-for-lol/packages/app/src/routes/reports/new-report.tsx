import type { DiscordGuildId } from "@scout-for-lol/data";
import { AskBar } from "@scout-for-lol/design-system/domain/ask/ask-bar";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { useNavigate } from "react-router";
import {
  ChannelAvailabilityMessage,
  channelAvailabilityForQuery,
  type DiscordChannel,
} from "#src/components/channel-select-support.tsx";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import {
  FriendlyPage,
  FriendlyPageLoading,
} from "#src/components/friendly-page.tsx";
import {
  NewReportForm,
  RiotIdError,
  useNewReport,
  useReportChoices,
} from "#src/components/report/new-report-form.tsx";
import {
  UnsavedFormDialog,
  useUnsavedForm,
} from "#src/hooks/use-unsaved-form.tsx";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { openExploreWithDraft } from "#src/lib/explore/explore-draft-link.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useRouteGuildId } from "#src/lib/routes/route-params.ts";

export function NewReport() {
  const guildId = useRouteGuildId();
  if (guildId === undefined) {
    return <p className="text-sm text-scout-danger">Invalid report route.</p>;
  }
  return <NewReportPage key={guildId} guildId={guildId} />;
}

function NewReportPage(props: { guildId: DiscordGuildId }) {
  const { guildId } = props;
  const trpc = useTRPC();
  const back = useSpaLink(`/g/${guildId}/reports`);
  const navigate = useNavigate();
  const channels = useQuery(trpc.guild.listChannels.queryOptions({ guildId }));
  const availability = channelAvailabilityForQuery(channels);
  const { loading, error, retry, choices } = useReportChoices(guildId);

  if (loading) return <FriendlyPageLoading rows={3} />;

  return (
    <FriendlyPage>
      <div className="mx-auto grid w-full min-w-0 max-w-[720px] gap-6">
        <PageTitle title="New report" back={{ label: "Reports", ...back }} />
        <RiotIdError error={error} onRetry={retry} />
        {availability.status === "ready" ? (
          <ReadyForm
            guildId={guildId}
            choices={choices}
            channels={channels.data ?? []}
          />
        ) : (
          <ChannelAvailabilityMessage
            availability={availability}
            onRetry={() => {
              void channels.refetch();
            }}
          />
        )}
        <section aria-labelledby="else-h" className="grid gap-3">
          <h2 id="else-h" className={SECTION_HEADING}>
            Something else in mind?
          </h2>
          <AskBar
            label="Ask Scout for a report"
            placeholder="My Ahri games against assassins, every Monday"
            onSubmit={(question) => {
              void openExploreWithDraft(navigate, question);
            }}
          />
        </section>
      </div>
    </FriendlyPage>
  );
}

function ReadyForm(props: {
  guildId: DiscordGuildId;
  choices: ReturnType<typeof useReportChoices>["choices"];
  channels: readonly DiscordChannel[];
}) {
  const navigate = useNavigate();
  const saved = useRef(false);
  const report = useNewReport({
    ...props,
    onCreated: (reportId) => {
      saved.current = true;
      void navigate(`/g/${props.guildId}/reports/${reportId.toString()}`);
    },
  });
  const blocker = useUnsavedForm(
    report.isDirty,
    report.pending,
    () => saved.current,
  );
  return (
    <>
      <NewReportForm
        report={report}
        choices={props.choices}
        channels={props.channels}
      />
      <UnsavedFormDialog blocker={blocker} />
    </>
  );
}
