import type {
  AgentOrphansOutput,
  WorktreeOrphan,
} from "@shepherdjerred/agents/contract";
import { AGENT_STATUS_LABEL } from "@shepherdjerred/agents/format";
import { QueryErrorState } from "@shepherdjerred/agents/ui";
import { Chip, CopyButton, Section, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { StaleNotice } from "#client/stale-notice.tsx";

import { agentsOrphansQuery } from "./api.ts";
import { PullRequestOwnershipSection } from "./pr-ownership-section.tsx";

function OwningAgentLink({
  agentKey,
}: {
  readonly agentKey: string;
}): React.JSX.Element {
  return (
    <Link
      to="/agents/$key"
      params={{ key: agentKey }}
      search={{ tab: "overview" }}
      className="hub-agents-link"
    >
      {agentKey}
    </Link>
  );
}

function OrphanFrame({
  title,
  query,
  loading,
  errorLabel,
  children,
}: {
  readonly title: string;
  readonly query: UseQueryResult<AgentOrphansOutput>;
  readonly loading: string;
  readonly errorLabel: string;
  readonly children: (orphans: AgentOrphansOutput) => React.JSX.Element;
}): React.JSX.Element {
  return (
    <LoadingBlock
      values={{ orphans: Loaded.fromQuery(query, [errorLabel]) }}
      fallback={
        <Section title={title} headingLevel={3}>
          <State kind="loading">{loading}</State>
        </Section>
      }
      renderError={(errors) => (
        <Section title={title} headingLevel={3}>
          <QueryErrorState
            message={`Unable to load ${errorLabel}: ${Loaded.messageOf(errors[0].error)}`}
            onRetry={() => {
              void query.refetch();
            }}
          />
        </Section>
      )}
    >
      {({ orphans }, meta) => (
        <>
          <StaleNotice errors={meta.errors} label={title} />
          {children(orphans)}
        </>
      )}
    </LoadingBlock>
  );
}

function WorktreeOrphanList({
  items,
}: {
  readonly items: readonly WorktreeOrphan[];
}): React.JSX.Element {
  return (
    <Section
      title="Worktrees"
      headingLevel={3}
      count={items.length}
      actions={
        <CopyButton
          text="toolkit agent orphans --kind worktree --json"
          label="Copy CLI"
          variant="text"
        />
      }
    >
      {items.length === 0 ? (
        <State kind="empty">No orphan worktrees.</State>
      ) : (
        <ul className="hub-agents-list" role="list">
          {items.map((item) => (
            <li
              key={`${item.machineId ?? ""}:${item.hostname}:${item.path}`}
              className="hub-agents-row"
            >
              <div className="hub-agents-row-head">
                <div className="hub-agents-identity">
                  <code className="hub-agents-key">{item.path}</code>
                  <CopyButton
                    text={item.path}
                    label={`Copy path ${item.path}`}
                  />
                  <Chip>{item.hostname}</Chip>
                  <OwningAgentLink agentKey={item.agentKey} />
                </div>
                <Chip
                  label="Root"
                  value={AGENT_STATUS_LABEL[item.rootStatus]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function HubOrphansSection(): React.JSX.Element {
  const worktrees = useQuery(agentsOrphansQuery("worktree"));
  return (
    <Section title="Orphans">
      <OrphanFrame
        title="Worktrees"
        query={worktrees}
        loading="Loading orphan worktrees…"
        errorLabel="orphan worktrees"
      >
        {(orphans) =>
          orphans.kind === "worktree" ? (
            <WorktreeOrphanList items={orphans.items} />
          ) : (
            <State kind="error">
              Orphan worktrees response had kind {orphans.kind}.
            </State>
          )
        }
      </OrphanFrame>
      <PullRequestOwnershipSection />
    </Section>
  );
}
