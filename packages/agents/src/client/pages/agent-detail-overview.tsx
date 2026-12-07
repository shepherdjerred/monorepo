import type { AgentProfile, AgentRecord } from "#shared/contract.ts";
import {
  Chip,
  CopyButton,
  DescriptionList,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Link } from "@tanstack/react-router";
import {
  AGENT_STATUS_LABEL,
  buildReachCommand,
  buildSendCommand,
  formatShortTime,
  prioritySeverity,
  statusSeverity,
} from "#client/format.ts";
import { buildAgentRuntimeItems } from "#client/ui.tsx";

function HierarchySection({
  parentKey,
  childrenAgents,
}: {
  readonly parentKey: string | null;
  readonly childrenAgents: readonly AgentRecord[];
}): React.JSX.Element {
  const totalCount = (parentKey === null ? 0 : 1) + childrenAgents.length;
  return (
    <Section title="Hierarchy" count={totalCount}>
      {totalCount === 0 ? (
        <State kind="empty">No parent or child subagents recorded.</State>
      ) : (
        <div className="agents-detail-section-pad">
          {parentKey === null ? null : (
            <p>
              <strong>Parent:</strong>{" "}
              <Link
                to="/a/$key"
                params={{ key: parentKey }}
                search={{ tab: "overview" }}
                className="agents-inline-link agents-key"
              >
                {parentKey}
              </Link>
            </p>
          )}
          {childrenAgents.length === 0 ? null : (
            <>
              <p>
                <strong>{`Child subagents (${String(childrenAgents.length)}):`}</strong>
              </p>
              <ul className="agents-list">
                {childrenAgents.map((child) => (
                  <li key={child.key} className="agents-row">
                    <div className="agents-row-head">
                      <div className="agents-row-identity">
                        <StatusGlyph
                          severity={statusSeverity(child.status)}
                          label={AGENT_STATUS_LABEL[child.status]}
                        />
                        <Link
                          to="/a/$key"
                          params={{ key: child.key }}
                          search={{ tab: "overview" }}
                          className="agents-row-link"
                        >
                          {child.name}
                        </Link>
                        <span className="agents-key">{child.key}</span>
                      </div>
                      <div className="agents-chips">
                        {child.hostname === null ? null : (
                          <Chip>{child.hostname}</Chip>
                        )}
                        {child.model === null ? null : (
                          <Chip>{child.model}</Chip>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Section>
  );
}

export function OverviewTab({
  profile,
}: {
  readonly profile: AgentProfile;
}): React.JSX.Element {
  const { agent, children, priority } = profile;
  const reachCmd = buildReachCommand(agent);
  const sendCmd = buildSendCommand(agent);
  const priorityLabel =
    priority?.priority === null || priority?.priority === undefined
      ? null
      : priority.priority.toUpperCase();

  return (
    <>
      <Section title="Runtime & identity">
        <DescriptionList
          label="Agent runtime and identity"
          items={buildAgentRuntimeItems(agent, {
            chipsClassName: "agents-chips",
            formatTime: formatShortTime,
            includeBrimSessionId: true,
            includeHeartbeat: true,
          })}
        />
      </Section>

      <Section
        title="Herdr & reachability"
        actions={
          priorityLabel === null ? undefined : (
            <Chip
              severity={prioritySeverity(priority?.priority)}
              label="Priority"
              value={priorityLabel}
            />
          )
        }
      >
        <DescriptionList
          label="Herdr terminal attachment"
          items={[
            { label: "Core ID", value: agent.herdrCoreId ?? "—", mono: true },
            { label: "hcAddress", value: agent.hcAddress ?? "—", mono: true },
            { label: "Terminal", value: agent.hcTerminal ?? "—", mono: true },
            {
              label: "Space",
              value: agent.herdrSpaceName ?? agent.herdrSpace ?? "—",
            },
            {
              label: "Tab",
              value: agent.herdrTabName ?? agent.herdrTab ?? "—",
            },
            { label: "Pane", value: agent.herdrPane ?? "—", mono: true },
          ]}
        />
        <div className="agents-reach-grid">
          <div className="agents-command-box">
            <code>{reachCmd}</code>
            <CopyButton text={reachCmd} label="Copy reach" variant="text" />
          </div>
          <div className="agents-command-box">
            <code>{sendCmd}</code>
            <CopyButton text={sendCmd} label="Copy send" variant="text" />
          </div>
        </div>
      </Section>

      <HierarchySection parentKey={agent.parentKey} childrenAgents={children} />
    </>
  );
}
