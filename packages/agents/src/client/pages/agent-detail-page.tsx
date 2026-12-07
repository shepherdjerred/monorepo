import {
  searchText,
  useRouteSearch,
  zodSearch,
} from "@shepherdjerred/console-client";
import {
  BackLink,
  Chip,
  HeaderBar,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { z } from "zod";
import { StaleBanner } from "#client/components/stale-banner.tsx";
import { AGENT_STATUS_LABEL, statusSeverity } from "#client/format.ts";
import { AgentDetailTabsBar, QueryErrorState } from "#client/ui.tsx";
import { LinksTab } from "#client/pages/agent-detail-links.tsx";
import { OverviewTab } from "#client/pages/agent-detail-overview.tsx";
import {
  PlansTab,
  TimelineTab,
  TranscriptTab,
  WorktreesTab,
} from "#client/pages/agent-detail-tabs.tsx";
import { useTRPC } from "#client/trpc.ts";

export const AGENT_DETAIL_TABS = [
  "overview",
  "transcript",
  "plans",
  "worktrees",
  "links",
  "timeline",
] as const;

const AgentDetailTabSchema = z.enum(AGENT_DETAIL_TABS);

export type AgentDetailTab = (typeof AGENT_DETAIL_TABS)[number];

export const agentDetailSearch = zodSearch({
  tab: searchText.pipe(AgentDetailTabSchema),
  planId: searchText,
});

export type AgentDetailSearch = ReturnType<typeof agentDetailSearch>;

const AgentDetailParamsSchema = z.object({ key: z.string() });

export function AgentDetailPage(): React.JSX.Element {
  const trpc = useTRPC();
  const rawParams: unknown = useParams({ strict: false });
  const parsedParams = AgentDetailParamsSchema.safeParse(rawParams);
  const key = parsedParams.success ? parsedParams.data.key : "";
  const search = useRouteSearch(agentDetailSearch);
  const navigate = useNavigate();

  const activeTab: AgentDetailTab = search.tab ?? "overview";

  const profileQuery = useQuery(trpc.agents.byKey.queryOptions({ key }));

  function updateSearch(patch: Partial<AgentDetailSearch>): void {
    void navigate({
      to: "/a/$key",
      params: { key },
      search: { ...search, ...patch },
      replace: true,
    });
  }

  const backLead = (
    <BackLink
      href="/"
      label="Fleet"
      renderLink={(link) => (
        <Link to="/" className={link.className}>
          {link.children}
        </Link>
      )}
    />
  );

  return (
    <LoadingBlock
      values={{
        profile: Loaded.fromQuery(profileQuery, ["agent"]),
      }}
      fallback={
        <>
          <HeaderBar title={key} titleId="main-heading" lead={backLead} />
          <main id="main" className="agents-main">
            <State kind="loading">Loading agent profile…</State>
          </main>
        </>
      }
      renderError={(errors) => (
        <>
          <HeaderBar title={key} titleId="main-heading" lead={backLead} />
          <main id="main" className="agents-main">
            <QueryErrorState
              message={`Unable to load agent: ${Loaded.messageOf(errors[0].error)}`}
              onRetry={() => {
                void profileQuery.refetch();
              }}
            />
          </main>
        </>
      )}
    >
      {({ profile }, meta) => (
        <>
          <HeaderBar
            title={profile.agent.name}
            titleId="main-heading"
            lead={backLead}
            tabs={
              <AgentDetailTabsBar
                activeTab={activeTab}
                profile={profile}
                onChange={(nextTab) => {
                  updateSearch({ tab: nextTab });
                }}
              />
            }
            actions={
              <span className="agents-chips">
                <StatusGlyph
                  severity={statusSeverity(profile.agent.status)}
                  label={AGENT_STATUS_LABEL[profile.agent.status]}
                />
                {profile.agent.hostname === null ? null : (
                  <Chip>{profile.agent.hostname}</Chip>
                )}
              </span>
            }
          />

          <main id="main" className="agents-main">
            <StaleBanner errors={meta.errors} label="Agent profile" />
            {activeTab === "overview" ? (
              <OverviewTab profile={profile} />
            ) : null}
            {activeTab === "transcript" ? (
              <TranscriptTab agentKey={profile.agent.key} />
            ) : null}
            {activeTab === "plans" ? (
              <PlansTab
                plans={profile.plans}
                selectedPlanId={search.planId}
                onSelectPlan={(planId) => {
                  updateSearch({ tab: "plans", planId });
                }}
              />
            ) : null}
            {activeTab === "worktrees" ? (
              <WorktreesTab worktrees={profile.worktrees} />
            ) : null}
            {activeTab === "links" ? <LinksTab links={profile.links} /> : null}
            {activeTab === "timeline" ? (
              <TimelineTab snapshots={profile.snapshots} />
            ) : null}
          </main>
        </>
      )}
    </LoadingBlock>
  );
}
