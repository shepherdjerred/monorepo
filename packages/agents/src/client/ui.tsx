import type {
  AgentHarness,
  AgentProfile,
  AgentRecord,
  AgentStatus,
  AgentTranscriptOutput,
  AgentWorktree,
  DiscoverHit,
  DiscoverHitKind,
  ListAgentsInput,
} from "#shared/contract.ts";
import {
  Banner,
  Button,
  Chip,
  ExactTime,
  RelativeTime,
  Section,
  State,
  StatusGlyph,
  Tabs,
  type DescriptionItem,
  type TabOption,
} from "@shepherdjerred/console-ui";
import {
  AGENT_STATUS_LABEL,
  machineGroupOf,
  readAgentWorktreeMeta,
  statusSeverity,
  worktreeSeverity,
} from "#client/format.ts";

const PREFERRED_MACHINE_ORDER = ["macbook", "karpathy", "cluster"];

export function groupAgentsByMachine(items: readonly AgentRecord[]): readonly {
  readonly group: string;
  readonly agents: readonly AgentRecord[];
}[] {
  const map = new Map<string, AgentRecord[]>();
  for (const agent of items) {
    const group = machineGroupOf(agent);
    const bucket = map.get(group) ?? [];
    bucket.push(agent);
    map.set(group, bucket);
  }
  const keys = [...map.keys()].toSorted((a, b) => {
    const indexA = PREFERRED_MACHINE_ORDER.indexOf(a);
    const indexB = PREFERRED_MACHINE_ORDER.indexOf(b);
    if (indexA !== -1 && indexB !== -1) return indexA - indexB;
    if (indexA !== -1) return -1;
    if (indexB !== -1) return 1;
    return a.localeCompare(b);
  });
  return keys.map((group) => ({ group, agents: map.get(group) ?? [] }));
}

export function buildFleetListQueryInput(search: {
  readonly status?: AgentStatus | undefined;
  readonly harness?: AgentHarness | undefined;
  readonly q?: string | undefined;
  readonly scope?: "live" | "all" | undefined;
}): ListAgentsInput {
  const scope = search.scope ?? "live";
  const activeOnly = scope === "live" && search.status === undefined;
  return {
    activeOnly,
    ...(search.status === undefined ? {} : { status: search.status }),
    ...(search.harness === undefined ? {} : { harness: search.harness }),
    ...(search.q === undefined ? {} : { query: search.q }),
    limit: 100,
  };
}

export function tabForDiscoverHit(
  hit: DiscoverHit,
): "overview" | "transcript" | "plans" | "worktrees" | "links" {
  switch (hit.kind) {
    case "transcript": {
      return "transcript";
    }
    case "plan": {
      return "plans";
    }
    case "worktree": {
      return "worktrees";
    }
    case "link": {
      return "links";
    }
    case "active_agent":
    case "historical_agent": {
      return "overview";
    }
  }
}

export function groupDiscoverHits(
  hits: readonly DiscoverHit[],
): ReadonlyMap<DiscoverHitKind, readonly DiscoverHit[]> {
  const grouped = new Map<DiscoverHitKind, DiscoverHit[]>();
  for (const hit of hits) {
    const bucket = grouped.get(hit.kind) ?? [];
    bucket.push(hit);
    grouped.set(hit.kind, bucket);
  }
  return grouped;
}

export type AgentDetailSectionTab =
  | "overview"
  | "transcript"
  | "plans"
  | "worktrees"
  | "links"
  | "timeline";

export function AgentMetaChips({
  agent,
  className,
  keyClassName,
}: {
  readonly agent: AgentRecord;
  readonly className: string;
  readonly keyClassName: string;
}): React.JSX.Element {
  const { branch, worktree } = readAgentWorktreeMeta(agent);
  const herdrLabel = [agent.herdrSpaceName, agent.herdrTabName]
    .flatMap((part) => (part !== null && part.length > 0 ? [part] : []))
    .join(" / ");

  return (
    <div className={className}>
      {agent.model === null ? null : <Chip label="Model" value={agent.model} />}
      {agent.effort === null ? null : (
        <Chip label="Effort" value={agent.effort} />
      )}
      {agent.hostname === null ? null : (
        <Chip label="Host" value={agent.hostname} />
      )}
      {branch === null ? null : <Chip label="Branch" value={branch} />}
      {herdrLabel.length === 0 ? null : (
        <Chip label="Herdr" value={herdrLabel} />
      )}
      {agent.hcAddress === null ? null : (
        <Chip label="Terminal" value={agent.hcAddress} />
      )}
      {worktree === null ? null : (
        <span className={keyClassName} title={worktree}>
          {worktree}
        </span>
      )}
    </div>
  );
}

export function buildAgentRuntimeItems(
  agent: AgentRecord,
  options: {
    readonly chipsClassName: string;
    readonly formatTime: (iso: string) => string;
    readonly includeBrimSessionId?: boolean | undefined;
    readonly includeHeartbeat?: boolean | undefined;
  },
): readonly DescriptionItem[] {
  const { branch, worktree } = readAgentWorktreeMeta(agent);
  const machine =
    [agent.hostname, agent.machineId, agent.platform]
      .flatMap((part) => (part !== null && part.length > 0 ? [part] : []))
      .join(" · ") || "—";
  const harnessText =
    agent.harness === null
      ? "—"
      : agent.harnessVersion === null
        ? agent.harness
        : `${agent.harness} ${agent.harnessVersion}`;

  return [
    { label: "Key", value: agent.key, mono: true, wide: true },
    { label: "Kind", value: agent.kind },
    {
      label: "Status",
      value: (
        <span className={options.chipsClassName}>
          <StatusGlyph
            severity={statusSeverity(agent.status)}
            label={AGENT_STATUS_LABEL[agent.status]}
          />
          {agent.terminalState === null ? null : (
            <Chip severity="info">{agent.terminalState}</Chip>
          )}
          {agent.exitReason === null ? null : <Chip>{agent.exitReason}</Chip>}
        </span>
      ),
    },
    { label: "Machine", value: machine },
    { label: "Harness", value: harnessText },
    { label: "Model", value: agent.model ?? "—", mono: true },
    { label: "Effort", value: agent.effort ?? "—" },
    { label: "Cost provenance", value: agent.costProvenance ?? "—" },
    { label: "Branch", value: branch ?? "—", mono: true },
    { label: "Worktree", value: worktree ?? "—", mono: true, wide: true },
    { label: "Session ID", value: agent.sessionId ?? "—", mono: true },
    ...(options.includeBrimSessionId === true
      ? [
          {
            label: "Brim session ID",
            value: agent.brimSessionId ?? "—",
            mono: true,
          },
        ]
      : []),
    {
      label: "Session file",
      value: agent.sessionFile ?? "—",
      mono: true,
      wide: true,
    },
    { label: "Started", value: <ExactTime value={agent.startedAt} /> },
    {
      label: "Last activity",
      value: (
        <span>
          <RelativeTime value={agent.lastActivityAt} />{" "}
          {`(${options.formatTime(agent.lastActivityAt)})`}
        </span>
      ),
    },
    ...(options.includeHeartbeat === true
      ? [
          {
            label: "Last heartbeat",
            value: (
              <span>
                <RelativeTime value={agent.lastHeartbeatAt} />{" "}
                {`(seen ${String(agent.seenCount)}×)`}
              </span>
            ),
          },
        ]
      : []),
    ...(agent.endedAt === null
      ? []
      : [{ label: "Ended", value: <ExactTime value={agent.endedAt} /> }]),
  ];
}

export function agentDetailSectionTabOptions(
  profile: AgentProfile,
): readonly TabOption<AgentDetailSectionTab>[] {
  return [
    { value: "overview", label: "Overview" },
    { value: "transcript", label: "Transcript" },
    { value: "plans", label: "Plans", count: profile.plans.length },
    {
      value: "worktrees",
      label: "Worktrees",
      count: profile.worktrees.length,
    },
    { value: "links", label: "Links", count: profile.links.length },
    {
      value: "timeline",
      label: "Timeline",
      count: profile.snapshots.length,
    },
  ];
}

export function AgentDetailTabsBar({
  activeTab,
  profile,
  onChange,
}: {
  readonly activeTab: AgentDetailSectionTab;
  readonly profile: AgentProfile;
  readonly onChange: (nextTab: AgentDetailSectionTab) => void;
}): React.JSX.Element {
  return (
    <Tabs
      label="Agent sections"
      value={activeTab}
      onChange={onChange}
      options={agentDetailSectionTabOptions(profile)}
    />
  );
}

export function FleetScopeTabs({
  scope,
  onChange,
}: {
  readonly scope: "live" | "all";
  readonly onChange: (nextScope: "live" | "all") => void;
}): React.JSX.Element {
  return (
    <Tabs
      label="Agent scope"
      value={scope}
      onChange={onChange}
      options={[
        { value: "live", label: "Now" },
        { value: "all", label: "All recent" },
      ]}
    />
  );
}

export function QueryErrorState({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}): React.JSX.Element {
  return (
    <State kind="error" action={<Button onClick={onRetry}>Retry</Button>}>
      {message}
    </State>
  );
}

export function TranscriptBody({
  transcript,
  listClassName,
  turnClassName,
  headClassName,
  bodyClassName,
  showSourceChip = false,
}: {
  readonly transcript: AgentTranscriptOutput;
  readonly listClassName: string;
  readonly turnClassName: string;
  readonly headClassName: string;
  readonly bodyClassName: string;
  readonly showSourceChip?: boolean | undefined;
}): React.JSX.Element {
  return (
    <>
      {transcript.warnings.map((warning) => (
        <Banner key={warning} severity="info">
          {warning}
        </Banner>
      ))}
      {!transcript.found || transcript.messages.length === 0 ? (
        <State kind="empty">
          No archived transcript is available for this agent yet.
        </State>
      ) : (
        <Section
          title={transcript.session?.title ?? "Transcript"}
          count={`${String(transcript.messages.length)} / ${String(transcript.totalMessages)} turns`}
          actions={
            showSourceChip && transcript.session !== null ? (
              <Chip label="Source" value={transcript.session.source} />
            ) : undefined
          }
        >
          <ol className={listClassName} aria-label="Conversation transcript">
            {transcript.messages.map((message, index) => (
              <li
                key={`${String(index)}-${message.role}-${message.timestamp ?? "na"}`}
                className={turnClassName}
                data-role={message.role}
              >
                <div className={headClassName}>
                  <Chip
                    severity={
                      message.role === "user"
                        ? "info"
                        : message.role === "assistant"
                          ? "ok"
                          : "unknown"
                    }
                  >
                    {message.role}
                  </Chip>
                  {message.toolName === undefined ||
                  message.toolName === null ? null : (
                    <Chip label="Tool" value={message.toolName} />
                  )}
                  {message.timestamp === null ? null : (
                    <ExactTime value={message.timestamp} />
                  )}
                </div>
                <pre className={bodyClassName}>{message.text}</pre>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </>
  );
}

export function WorktreesTable({
  worktrees,
  wrapClassName,
  chipsClassName,
  mutedClassName,
  formatTime,
  showFullTimestamps = false,
  emptyMessage = "No worktrees recorded for this agent.",
}: {
  readonly worktrees: readonly AgentWorktree[];
  readonly wrapClassName: string;
  readonly chipsClassName: string;
  readonly mutedClassName: string;
  readonly formatTime: (iso: string) => string;
  readonly showFullTimestamps?: boolean | undefined;
  readonly emptyMessage?: string | undefined;
}): React.JSX.Element {
  if (worktrees.length === 0) {
    return <State kind="empty">{emptyMessage}</State>;
  }

  return (
    <Section title="Worktrees" count={worktrees.length}>
      <div
        className={`${wrapClassName} ui-table-scroll`}
        role="region"
        aria-label="Agent worktrees"
        tabIndex={0}
      >
        <table className="ui-table">
          <thead>
            <tr>
              <th scope="col">Host</th>
              <th scope="col">Path</th>
              <th scope="col">Branch</th>
              <th scope="col">HEAD</th>
              <th scope="col">Flags</th>
              <th scope="col">Status</th>
              <th scope="col">
                {showFullTimestamps ? "Timestamps" : "Last seen"}
              </th>
            </tr>
          </thead>
          <tbody>
            {worktrees.map((wt) => {
              const hasFlags = wt.createdByAgent || wt.dirty || wt.isHerdrPool;
              return (
                <tr key={wt.id}>
                  <td>{wt.hostname}</td>
                  <td className="ui-mono">{wt.path}</td>
                  <td className="ui-mono">{wt.branch ?? "—"}</td>
                  <td className="ui-mono" title={wt.headSha ?? undefined}>
                    {wt.headSha === null ? "—" : wt.headSha.slice(0, 10)}
                  </td>
                  <td>
                    <span className={chipsClassName}>
                      {wt.createdByAgent ? (
                        <Chip severity="info">createdByAgent</Chip>
                      ) : null}
                      {wt.dirty ? <Chip severity="warning">dirty</Chip> : null}
                      {wt.isHerdrPool ? <Chip>herdr pool</Chip> : null}
                      {showFullTimestamps && !hasFlags ? "—" : null}
                    </span>
                  </td>
                  <td>
                    <Chip severity={worktreeSeverity(wt.status, wt.dirty)}>
                      {wt.status}
                    </Chip>
                  </td>
                  {showFullTimestamps ? (
                    <td>
                      <div className={mutedClassName}>
                        {`First: ${formatTime(wt.firstSeenAt)}`}
                      </div>
                      <div className={mutedClassName}>
                        {`Last: ${formatTime(wt.lastSeenAt)}`}
                      </div>
                      {wt.removedAt === null ? null : (
                        <div className={mutedClassName}>
                          {`Removed: ${formatTime(wt.removedAt)}`}
                        </div>
                      )}
                    </td>
                  ) : (
                    <td className={mutedClassName}>
                      {formatTime(wt.lastSeenAt)}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
