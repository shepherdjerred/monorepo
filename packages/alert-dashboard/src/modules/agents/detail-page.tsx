import {
  AGENT_STATUS_LABEL,
  prioritySeverity,
  statusSeverity,
} from "@shepherdjerred/agents/format";
import {
  agentDisplayName,
  formatPriorityLabel,
  readAgentHerdrMeta,
} from "@shepherdjerred/agents/usage-format";
import {
  agentDetailSectionTabOptions,
  QueryErrorState,
} from "@shepherdjerred/agents/ui";
import { useRouteSearch } from "@shepherdjerred/console-client";
import {
  BackLink,
  Button,
  Chip,
  CopyButton,
  RelativeTime,
  State,
  StatusGlyph,
  Tabs,
  type TabOption,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";

import {
  agentByKeyQuery,
  agentDetailSearch,
  type AgentDetailSearch,
  type HubAgentDetailTab,
} from "./api.ts";
import { HubOwnershipGraphTab } from "./detail-graph.tsx";
import { HubLinksTab, HubTimelineTab } from "./detail-links.tsx";
import {
  HubOverviewTab,
  HubPlansTab,
  HubTranscriptTab,
  HubWorktreesTab,
} from "./detail-sections.tsx";
import "./agents.css";

export function AgentDetailPageView({
  agentKey,
}: {
  readonly agentKey: string;
}): React.JSX.Element {
  const search = useRouteSearch(agentDetailSearch);
  const navigate = useNavigate();
  const activeTab: HubAgentDetailTab = search.tab ?? "overview";

  const profileQuery = useQuery(agentByKeyQuery(agentKey));

  function updateSearch(patch: Partial<AgentDetailSearch>): void {
    const merged = { ...search, ...patch };
    const next: Record<string, string> = {};
    for (const [k, value] of Object.entries(merged)) {
      if (typeof value === "string" && value.length > 0) {
        next[k] = value;
      }
    }
    void navigate({
      to: "/agents/$key",
      params: { key: agentKey },
      search: next,
      replace: true,
    });
  }

  const backLead = (
    <BackLink
      href="/agents"
      label="Agents"
      renderLink={(link) => (
        <Link to="/agents" className={link.className}>
          {link.children}
        </Link>
      )}
    />
  );

  return (
    <main className="hub-agents-page">
      <LoadingBlock
        values={{ profile: Loaded.fromQuery(profileQuery, ["agent"]) }}
        fallback={
          <>
            <title>{`${agentKey} · Agents · Hub`}</title>
            <PageHeading title={agentKey} lead={backLead} />
            <State kind="loading">Loading agent profile…</State>
          </>
        }
        renderError={(errors) => (
          <>
            <title>{`${agentKey} · Agents · Hub`}</title>
            <PageHeading title={agentKey} lead={backLead} />
            <QueryErrorState
              message={`Unable to load agent: ${Loaded.messageOf(errors[0].error)}`}
              onRetry={() => {
                void profileQuery.refetch();
              }}
            />
          </>
        )}
      >
        {({ profile }, meta) => {
          const displayName = agentDisplayName(profile.agent);
          const herdrMeta = readAgentHerdrMeta(profile.agent);
          const priorityLabel = formatPriorityLabel(profile.priority?.priority);
          return (
            <>
              <title>{`${displayName} · Agents · Hub`}</title>
              <PageHeading
                title={displayName}
                lead={backLead}
                meta={
                  <>
                    Seen <RelativeTime value={profile.agent.lastActivityAt} />
                  </>
                }
                tabs={
                  <Tabs
                    label="Agent sections"
                    value={activeTab}
                    onChange={(nextTab) => {
                      updateSearch({ tab: nextTab });
                    }}
                    options={
                      [
                        ...agentDetailSectionTabOptions(profile),
                        { value: "graph", label: "Graph" },
                      ] satisfies readonly TabOption<HubAgentDetailTab>[]
                    }
                  />
                }
              >
                <span className="hub-agents-chips">
                  <StatusGlyph
                    severity={statusSeverity(profile.agent.status)}
                    label={AGENT_STATUS_LABEL[profile.agent.status]}
                  />
                  {priorityLabel === null ? null : (
                    <Chip
                      severity={prioritySeverity(profile.priority?.priority)}
                    >
                      {priorityLabel}
                    </Chip>
                  )}
                  {herdrMeta.pinned ? (
                    <Chip severity="info">Pinned</Chip>
                  ) : null}
                  {profile.agent.hostname === null ? null : (
                    <Chip>{profile.agent.hostname}</Chip>
                  )}
                  <Link
                    to="/browsers"
                    search={{ q: profile.agent.key }}
                    className="hub-agents-inline-link"
                  >
                    Browsers
                  </Link>
                  <CopyButton
                    text={profile.agent.key}
                    label="Copy key"
                    variant="text"
                  />
                  <CopyButton
                    text={`toolkit agent show ${profile.agent.key} --json`}
                    label="Copy CLI"
                    variant="text"
                  />
                  <Button
                    onClick={() => {
                      void profileQuery.refetch();
                    }}
                    aria-label="Refresh agent profile"
                  >
                    <RefreshCwIcon size={14} aria-hidden="true" />
                    Refresh
                  </Button>
                </span>
              </PageHeading>

              <StaleNotice errors={meta.errors} label="Agent profile" />
              {activeTab === "overview" ? (
                <HubOverviewTab profile={profile} />
              ) : null}
              {activeTab === "transcript" ? (
                <HubTranscriptTab agentKey={profile.agent.key} />
              ) : null}
              {activeTab === "plans" ? (
                <HubPlansTab
                  plans={profile.plans}
                  selectedPlanId={search.planId}
                  onSelectPlan={(planId) => {
                    updateSearch({ tab: "plans", planId });
                  }}
                />
              ) : null}
              {activeTab === "worktrees" ? (
                <HubWorktreesTab worktrees={profile.worktrees} />
              ) : null}
              {activeTab === "links" ? (
                <HubLinksTab links={profile.links} />
              ) : null}
              {activeTab === "timeline" ? (
                <HubTimelineTab snapshots={profile.snapshots} />
              ) : null}
              {activeTab === "graph" ? (
                <HubOwnershipGraphTab agentKey={profile.agent.key} />
              ) : null}
            </>
          );
        }}
      </LoadingBlock>
    </main>
  );
}
