import type {
  AgentPlan,
  AgentProfile,
  AgentWorktree,
} from "@shepherdjerred/agents/contract";
import {
  AGENT_STATUS_LABEL,
  buildReachCommand,
  buildSendCommand,
  prioritySeverity,
  statusSeverity,
} from "@shepherdjerred/agents/format";
import {
  agentDisplayName,
  formatPriorityLabel,
  readAgentHerdrMeta,
} from "@shepherdjerred/agents/usage-format";
import {
  buildAgentRuntimeItems,
  QueryErrorState,
  TranscriptBody,
  WorktreesTable,
} from "@shepherdjerred/agents/ui";
import { buildAgentUsageItems } from "@shepherdjerred/agents/usage-ui";
import {
  Chip,
  CopyButton,
  DescriptionList,
  Section,
  State,
  StatusGlyph,
  formatBytes,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { StaleNotice } from "#client/stale-notice.tsx";
import { formatInstant } from "#client/time.ts";

import { agentPlanContentQuery, agentTranscriptQuery } from "./api.ts";
import { HubAgentBrowserSessions } from "./detail-browser-sessions.tsx";

function HubUsageSection({
  usage,
}: {
  readonly usage: AgentProfile["usage"];
}): React.JSX.Element {
  return (
    <Section
      title="LLM Usage"
      actions={
        <span className="hub-agents-chips">
          <Link to="/llm/traces" className="hub-agents-inline-link">
            LLM Traces
          </Link>
          <Link to="/llm/spend" className="hub-agents-inline-link">
            LLM Spend
          </Link>
        </span>
      }
    >
      {usage === null ? (
        <State kind="empty">
          No LLM Gateway usage recorded for this agent yet.
        </State>
      ) : (
        <DescriptionList
          label="LLM usage summary"
          items={buildAgentUsageItems(usage, { formatTime: formatInstant })}
        />
      )}
    </Section>
  );
}

function orDash(value: string | null): string {
  return value ?? "—";
}

function buildHerdrItems(
  agent: AgentProfile["agent"],
  priorityText: string | null,
) {
  const herdrMeta = readAgentHerdrMeta(agent);
  return {
    herdrMeta,
    items: [
      { label: "Custom name", value: orDash(herdrMeta.customName) },
      { label: "Pinned", value: herdrMeta.pinned ? "Yes" : "No" },
      { label: "Status override", value: orDash(herdrMeta.statusOverride) },
      { label: "Task", value: orDash(herdrMeta.task) },
      { label: "Priority", value: orDash(priorityText) },
      { label: "Core ID", value: orDash(agent.herdrCoreId), mono: true },
      { label: "hcAddress", value: orDash(agent.hcAddress), mono: true },
      { label: "Terminal", value: orDash(agent.hcTerminal), mono: true },
      {
        label: "Space",
        value: agent.herdrSpaceName ?? agent.herdrSpace ?? "—",
      },
      { label: "Tab", value: agent.herdrTabName ?? agent.herdrTab ?? "—" },
      { label: "Pane", value: orDash(agent.herdrPane), mono: true },
    ],
  };
}

function HubHerdrSection({
  profile,
}: {
  readonly profile: AgentProfile;
}): React.JSX.Element {
  const { agent, priority } = profile;
  const reachCmd = buildReachCommand(agent);
  const sendCmd = buildSendCommand(agent);
  const priorityText = formatPriorityLabel(priority?.priority);
  const { herdrMeta, items } = buildHerdrItems(agent, priorityText);
  const hasActions = priorityText !== null || herdrMeta.pinned;

  return (
    <Section
      title="Herdr & reachability"
      actions={
        hasActions ? (
          <span className="hub-agents-chips">
            {herdrMeta.pinned ? <Chip severity="info">Pinned</Chip> : null}
            {priorityText === null ? null : (
              <Chip
                severity={prioritySeverity(priority?.priority)}
                label="Priority"
                value={priorityText}
              />
            )}
          </span>
        ) : undefined
      }
    >
      <DescriptionList label="Herdr attachment" items={items} />
      <div className="hub-agents-pad">
        <div className="hub-agents-command-box">
          <code>{reachCmd}</code>
          <CopyButton text={reachCmd} label="Copy reach" variant="text" />
        </div>
        <div className="hub-agents-command-box">
          <code>{sendCmd}</code>
          <CopyButton text={sendCmd} label="Copy send" variant="text" />
        </div>
      </div>
    </Section>
  );
}

export function HubOverviewTab({
  profile,
}: {
  readonly profile: AgentProfile;
}): React.JSX.Element {
  const { agent, children } = profile;

  return (
    <>
      <Section title="Runtime & identity">
        <DescriptionList
          label="Agent runtime and identity"
          items={buildAgentRuntimeItems(agent, {
            chipsClassName: "hub-agents-chips",
            formatTime: formatInstant,
          })}
        />
      </Section>

      <HubUsageSection usage={profile.usage} />

      <HubAgentBrowserSessions agent={agent} />

      <HubHerdrSection profile={profile} />

      <Section
        title="Hierarchy"
        count={(agent.parentKey === null ? 0 : 1) + children.length}
      >
        {agent.parentKey === null && children.length === 0 ? (
          <State kind="empty">No parent or child subagents recorded.</State>
        ) : (
          <div className="hub-agents-pad">
            {agent.parentKey === null ? null : (
              <p>
                <strong>Parent:</strong>{" "}
                <Link
                  to="/agents/$key"
                  params={{ key: agent.parentKey }}
                  search={{ tab: "overview" }}
                  className="hub-agents-inline-link hub-agents-key"
                >
                  {agent.parentKey}
                </Link>
              </p>
            )}
            {children.length === 0 ? null : (
              <ul className="hub-agents-list">
                {children.map((child) => (
                  <li key={child.key} className="hub-agents-row">
                    <div className="hub-agents-row-head">
                      <div className="hub-agents-identity">
                        <StatusGlyph
                          severity={statusSeverity(child.status)}
                          label={AGENT_STATUS_LABEL[child.status]}
                        />
                        <Link
                          to="/agents/$key"
                          params={{ key: child.key }}
                          search={{ tab: "overview" }}
                          className="hub-agents-link"
                        >
                          {agentDisplayName(child)}
                        </Link>
                        <span className="hub-agents-key">{child.key}</span>
                      </div>
                      {child.hostname === null ? null : (
                        <Chip>{child.hostname}</Chip>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Section>
    </>
  );
}

export function HubTranscriptTab({
  agentKey,
}: {
  readonly agentKey: string;
}): React.JSX.Element {
  const query = useQuery(
    agentTranscriptQuery({ agentKey, limit: 500, offset: 0 }, true),
  );

  return (
    <LoadingBlock
      values={{ transcript: Loaded.fromQuery(query, ["transcript"]) }}
      fallback={<State kind="loading">Loading archived transcript…</State>}
      renderError={(errors) => (
        <QueryErrorState
          message={`Failed to load transcript: ${Loaded.messageOf(errors[0].error)}`}
          onRetry={() => {
            void query.refetch();
          }}
        />
      )}
    >
      {({ transcript }, meta) => (
        <>
          <StaleNotice errors={meta.errors} label="Transcript" />
          <TranscriptBody
            transcript={transcript}
            listClassName="hub-agents-list"
            turnClassName="hub-agents-turn"
            headClassName="hub-agents-chips"
            bodyClassName="hub-agents-turn-body"
          />
        </>
      )}
    </LoadingBlock>
  );
}

export function HubPlansTab({
  plans,
  selectedPlanId,
  onSelectPlan,
}: {
  readonly plans: readonly AgentPlan[];
  readonly selectedPlanId: string | undefined;
  readonly onSelectPlan: (planId: string) => void;
}): React.JSX.Element {
  const activePlan =
    plans.find((plan) => plan.id === selectedPlanId) ?? plans[0];
  const contentQuery = useQuery(
    agentPlanContentQuery({ planId: activePlan?.id }, activePlan !== undefined),
  );

  if (activePlan === undefined || plans.length === 0) {
    return (
      <State kind="empty">No preserved plans recorded for this agent.</State>
    );
  }

  return (
    <Section title="Preserved plans" count={plans.length}>
      <div className="hub-agents-plans">
        <div role="list" aria-label="Preserved plans">
          {plans.map((plan) => (
            <button
              key={plan.id}
              type="button"
              className="hub-agents-plan-btn"
              aria-current={plan.id === activePlan.id ? "true" : undefined}
              onClick={() => {
                onSelectPlan(plan.id);
              }}
            >
              <strong>{plan.title}</strong>
              <span className="hub-agents-key">{plan.sourcePath}</span>
              <span className="hub-agents-muted">
                {formatBytes(plan.bytes)}
              </span>
            </button>
          ))}
        </div>

        <div className="hub-agents-pad">
          <div className="hub-agents-row-head">
            <strong>{activePlan.title}</strong>
            <div className="hub-agents-chips">
              {activePlan.artifactUrl === null ? null : (
                <Chip href={activePlan.artifactUrl} external>
                  Artifact
                </Chip>
              )}
              {contentQuery.data === undefined ? null : (
                <CopyButton
                  text={contentQuery.data.content}
                  label="Copy plan"
                  variant="text"
                />
              )}
            </div>
          </div>

          <LoadingBlock
            values={{
              content: Loaded.fromQuery(contentQuery, ["planContent"]),
            }}
            fallback={<State kind="loading">Loading preserved plan…</State>}
            renderError={(errors) => (
              <QueryErrorState
                message={`Failed to load plan: ${Loaded.messageOf(errors[0].error)}`}
                onRetry={() => {
                  void contentQuery.refetch();
                }}
              />
            )}
          >
            {({ content }, meta) => (
              <>
                <StaleNotice errors={meta.errors} label="Plan content" />
                <pre className="hub-agents-plan-body">{content.content}</pre>
              </>
            )}
          </LoadingBlock>
        </div>
      </div>
    </Section>
  );
}

export function HubWorktreesTab({
  worktrees,
}: {
  readonly worktrees: readonly AgentWorktree[];
}): React.JSX.Element {
  return (
    <WorktreesTable
      worktrees={worktrees}
      wrapClassName="hub-agents-table"
      chipsClassName="hub-agents-chips"
      mutedClassName="hub-agents-muted"
      formatTime={formatInstant}
    />
  );
}
