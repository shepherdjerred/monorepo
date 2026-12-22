import {
  AGENT_STATUSES,
  AgentHarnessSchema,
  AgentStatusSchema,
  KNOWN_AGENT_HARNESSES,
  type AgentInitiator,
  type AgentStatus,
} from "@shepherdjerred/agents/contract";
import { AGENT_STATUS_LABEL } from "@shepherdjerred/agents/format";
import {
  Button,
  SearchField,
  Tabs,
  type TabOption,
} from "@shepherdjerred/console-ui";

import type { AgentsFleetSearch } from "./api.ts";

export type InitiatorFilter = "all" | AgentInitiator;

export type InitiatorCounts = {
  readonly all: number;
  readonly human: number;
  readonly machine: number;
};

function optionalCount(value: number | undefined): { readonly count?: number } {
  return value === undefined ? {} : { count: value };
}

function buildInitiatorOptions(
  counts: InitiatorCounts | undefined,
): readonly TabOption<InitiatorFilter>[] {
  return [
    { value: "all", label: "All", ...optionalCount(counts?.all) },
    { value: "human", label: "Human", ...optionalCount(counts?.human) },
    { value: "machine", label: "Machine", ...optionalCount(counts?.machine) },
  ];
}

function hasActiveFilters(search: AgentsFleetSearch): boolean {
  return (
    search.machine !== undefined ||
    search.harness !== undefined ||
    search.status !== undefined ||
    search.initiator !== undefined ||
    search.q !== undefined
  );
}

export function FleetFilterToolbar({
  search,
  initiatorCounts,
  onUpdateSearch,
}: {
  readonly search: AgentsFleetSearch;
  readonly initiatorCounts: InitiatorCounts | undefined;
  readonly onUpdateSearch: (patch: Partial<AgentsFleetSearch>) => void;
}): React.JSX.Element {
  const initiatorFilter: InitiatorFilter = search.initiator ?? "all";
  return (
    <div
      className="ui-toolbar hub-agents-toolbar"
      role="search"
      aria-label="Filter agent fleet"
    >
      <div className="hub-agents-initiator-tabs">
        <Tabs
          label="Filter by initiator"
          value={initiatorFilter}
          onChange={(nextInitiator) => {
            onUpdateSearch({
              initiator: nextInitiator === "all" ? undefined : nextInitiator,
            });
          }}
          options={buildInitiatorOptions(initiatorCounts)}
        />
      </div>
      <SearchField
        label="Filter agents"
        placeholder="Filter key, name, model, branch…"
        value={search.q ?? ""}
        onChange={(event) => {
          const value = event.currentTarget.value.trim();
          onUpdateSearch({ q: value.length === 0 ? undefined : value });
        }}
      />
      <label className="hub-agents-field">
        Machine
        <select
          className="hub-agents-select"
          aria-label="Filter by machine"
          value={search.machine ?? ""}
          onChange={(event) => {
            const value = event.currentTarget.value;
            onUpdateSearch({ machine: value.length === 0 ? undefined : value });
          }}
        >
          <option value="">All machines</option>
          <option value="macbook">MacBook</option>
          <option value="karpathy">Karpathy</option>
          <option value="desktop">Desktop</option>
          <option value="cluster">Cluster</option>
        </select>
      </label>
      <label className="hub-agents-field">
        Harness
        <select
          className="hub-agents-select"
          aria-label="Filter by harness"
          value={search.harness ?? ""}
          onChange={(event) => {
            const parsed = AgentHarnessSchema.safeParse(
              event.currentTarget.value,
            );
            onUpdateSearch({
              harness: parsed.success ? parsed.data : undefined,
            });
          }}
        >
          <option value="">All harnesses</option>
          {KNOWN_AGENT_HARNESSES.map((harness) => (
            <option key={harness} value={harness}>
              {harness}
            </option>
          ))}
        </select>
      </label>
      <label className="hub-agents-field">
        Status
        <select
          className="hub-agents-select"
          aria-label="Filter by status"
          value={search.status ?? ""}
          onChange={(event) => {
            const parsed = AgentStatusSchema.safeParse(
              event.currentTarget.value,
            );
            const nextStatus: AgentStatus | undefined = parsed.success
              ? parsed.data
              : undefined;
            onUpdateSearch({
              status: nextStatus,
              ...(nextStatus === "ended" || nextStatus === "stale"
                ? { scope: "all" }
                : {}),
            });
          }}
        >
          <option value="">Any status</option>
          {AGENT_STATUSES.map((status) => (
            <option key={status} value={status}>
              {AGENT_STATUS_LABEL[status]}
            </option>
          ))}
        </select>
      </label>
      {hasActiveFilters(search) ? (
        <Button
          onClick={() => {
            onUpdateSearch({
              machine: undefined,
              harness: undefined,
              status: undefined,
              initiator: undefined,
              q: undefined,
            });
          }}
        >
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}
