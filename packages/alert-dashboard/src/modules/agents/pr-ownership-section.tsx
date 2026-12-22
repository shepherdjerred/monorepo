import {
  classifyPullRequestOwnership,
  toPullRequestOwnershipLink,
} from "@shepherdjerred/agent-identity/pr-ownership";
import type {
  OpenPullRequestInput,
  OwnershipAgentSummary,
  PrOwnershipReport,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import { QueryErrorState } from "@shepherdjerred/agents/ui";
import {
  Banner,
  Chip,
  Disclosure,
  FigureStrip,
  Section,
  State,
  type Figure,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { GitHubOpenPr } from "@shepherdjerred/ops-model/facets.ts";
import { useQuery } from "@tanstack/react-query";

import { StaleNotice } from "#client/stale-notice.tsx";
import {
  mergeOwnershipAgentSummaries,
  toMergeQueueBatchInput,
} from "#shared/pr-ownership";

import {
  agentsLinksByKindQuery,
  agentsListQuery,
  hubGithubFacetQuery,
  hubMergeBatchesQuery,
} from "./api.ts";
import { PrOwnershipRow } from "./pr-ownership-row.tsx";

const ACTIONABLE_GROUPS = [
  { state: "orphan", title: "Orphans" },
  { state: "queue_autopilot", title: "Queue autopilot" },
  { state: "owner_blocked", title: "Owner blocked" },
] as const;

function toOpenPullRequestInput(pr: GitHubOpenPr): OpenPullRequestInput {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    authorLogin: pr.authorLogin,
    isBot: pr.isRenovate || pr.authorKind.toLowerCase() === "bot",
    draft: pr.draft,
    branch: pr.branch,
    baseRefName: pr.baseRefName,
    mergeable: pr.mergeable,
    checks: pr.checks,
    labels: pr.labels,
    updatedAt: pr.updatedAt,
  };
}

function buildSummaryFigures(report: PrOwnershipReport): readonly Figure[] {
  const { counts } = report;
  return [
    {
      label: "Orphans",
      value: counts.orphan,
      severity: counts.orphan > 0 ? "error" : "ok",
    },
    {
      label: "Queue autopilot",
      value: counts.queue_autopilot,
      severity: counts.queue_autopilot > 0 ? "warning" : "ok",
    },
    {
      label: "Owner blocked",
      value: counts.owner_blocked,
      severity: counts.owner_blocked > 0 ? "warning" : "ok",
    },
    {
      label: "Active",
      value: counts.active,
      severity: counts.active > 0 ? "ok" : "unknown",
    },
    {
      label: "Exempt",
      value: counts.exempt,
    },
  ];
}

function PrOwnershipBody({
  report,
  agents,
  staleGithub,
}: {
  readonly report: PrOwnershipReport;
  readonly agents: readonly OwnershipAgentSummary[];
  readonly staleGithub: boolean;
}): React.JSX.Element {
  const byState = {
    orphan: report.items.filter((item) => item.state === "orphan"),
    queue_autopilot: report.items.filter(
      (item) => item.state === "queue_autopilot",
    ),
    owner_blocked: report.items.filter(
      (item) => item.state === "owner_blocked",
    ),
    active: report.items.filter((item) => item.state === "active"),
    exempt: report.items.filter((item) => item.state === "exempt"),
  };
  const actionableCount =
    byState.orphan.length +
    byState.queue_autopilot.length +
    byState.owner_blocked.length;

  return (
    <Section title="Pull requests" headingLevel={3} count={report.counts.total}>
      {staleGithub ? (
        <Banner severity="warning">
          GitHub pull request data may be stale.
        </Banner>
      ) : null}
      <FigureStrip
        label="Pull request ownership summary"
        figures={buildSummaryFigures(report)}
      />
      {report.counts.total === 0 ? (
        <State kind="empty">No open pull requests.</State>
      ) : actionableCount === 0 ? (
        <State kind="empty">
          No orphan, autopilot, or blocked pull requests.
        </State>
      ) : (
        ACTIONABLE_GROUPS.map(({ state, title }) => {
          const items = byState[state];
          if (items.length === 0) return null;
          return (
            <div key={state} className="hub-agents-pr-group">
              <div className="hub-agents-pr-group-head">
                <h4 className="hub-agents-pr-group-title">{title}</h4>
                <Chip>{items.length}</Chip>
              </div>
              <ul className="hub-agents-list" role="list">
                {items.map((entry) => (
                  <PrOwnershipRow
                    key={entry.refId}
                    entry={entry}
                    agents={agents}
                    showCommand
                  />
                ))}
              </ul>
            </div>
          );
        })
      )}
      {byState.active.length === 0 ? null : (
        <Disclosure title="Active" count={byState.active.length}>
          <ul className="hub-agents-list" role="list">
            {byState.active.map((entry) => (
              <PrOwnershipRow
                key={entry.refId}
                entry={entry}
                agents={agents}
                showCommand={false}
              />
            ))}
          </ul>
        </Disclosure>
      )}
      {byState.exempt.length === 0 ? null : (
        <Disclosure title="Exempt" count={byState.exempt.length}>
          <ul className="hub-agents-list" role="list">
            {byState.exempt.map((entry) => (
              <PrOwnershipRow
                key={entry.refId}
                entry={entry}
                agents={agents}
                showCommand={false}
              />
            ))}
          </ul>
        </Disclosure>
      )}
    </Section>
  );
}

export function PullRequestOwnershipSection(): React.JSX.Element {
  const githubQuery = useQuery(hubGithubFacetQuery());
  const mergeQuery = useQuery(hubMergeBatchesQuery());
  const agentsQuery = useQuery(agentsListQuery({ limit: 200 }));
  const linksQuery = useQuery(agentsLinksByKindQuery("pr"));

  return (
    <LoadingBlock
      values={{
        github: Loaded.fromQuery(githubQuery, ["GitHub pull requests"]),
        merge: Loaded.fromQuery(mergeQuery, ["merge queue"]),
        agents: Loaded.fromQuery(agentsQuery, ["agents"]),
        links: Loaded.fromQuery(linksQuery, ["PR links"]),
      }}
      fallback={
        <Section title="Pull requests" headingLevel={3}>
          <State kind="loading">Loading pull request ownership…</State>
        </Section>
      }
      renderError={(errors) => (
        <Section title="Pull requests" headingLevel={3}>
          <QueryErrorState
            message={`Unable to load pull request ownership: ${Loaded.messageOf(errors[0].error)}`}
            onRetry={() => {
              void githubQuery.refetch();
              void mergeQuery.refetch();
              void agentsQuery.refetch();
              void linksQuery.refetch();
            }}
          />
        </Section>
      )}
    >
      {({ github, merge, agents, links }, meta) => {
        const githubData = github?.data ?? null;
        if (githubData === null) {
          return (
            <Section title="Pull requests" headingLevel={3}>
              <StaleNotice errors={meta.errors} label="Pull requests" />
              <State kind="empty">
                GitHub pull request data is not available on this Hub.
              </State>
            </Section>
          );
        }
        const summaries = mergeOwnershipAgentSummaries(
          agents.items,
          links.items,
        );
        const report = classifyPullRequestOwnership({
          openPrs: githubData.openPrs.map((pr) => toOpenPullRequestInput(pr)),
          links: links.items.map((link) => toPullRequestOwnershipLink(link)),
          agents: summaries,
          mergeBatches: (merge?.items ?? []).map((batch) =>
            toMergeQueueBatchInput(batch),
          ),
        });
        return (
          <>
            <StaleNotice errors={meta.errors} label="Pull requests" />
            <PrOwnershipBody
              report={report}
              agents={summaries}
              staleGithub={github?.stale === true}
            />
          </>
        );
      }}
    </LoadingBlock>
  );
}
