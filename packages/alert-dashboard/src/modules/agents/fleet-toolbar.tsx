import {
  AGENT_STATUSES,
  AgentHarnessSchema,
  AgentStatusSchema,
  KNOWN_AGENT_HARNESSES,
  type AgentInitiator,
  type AgentStatus,
} from "@shepherdjerred/agents/contract";
import {
  AGENT_STATUS_LABEL,
  formatMachineGroupLabel,
  PREFERRED_MACHINE_ORDER,
} from "@shepherdjerred/agents/format";
import {
  Button,
  SearchField,
  Tabs,
  type TabOption,
} from "@shepherdjerred/console-ui";
import { useCallback, useRef, useState } from "react";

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

export function countActiveFilters(search: AgentsFleetSearch): number {
  let count = 0;
  if (search.machine !== undefined) count += 1;
  if (search.harness !== undefined) count += 1;
  if (search.status !== undefined) count += 1;
  if (search.initiator !== undefined) count += 1;
  if (search.q !== undefined) count += 1;
  return count;
}

/** The known machines, any other machine in the fleet, and the current filter. */
function machineOptions(
  machines: readonly string[],
  selected: string | undefined,
): readonly string[] {
  return [
    ...new Set([
      ...PREFERRED_MACHINE_ORDER,
      ...machines.toSorted((left, right) => left.localeCompare(right)),
      ...(selected === undefined ? [] : [selected]),
    ]),
  ];
}

const SEARCH_DELAY_MS = 250;

/**
 * The URL holds the trimmed query. While the field has focus it shows what was
 * typed, because reading the value back would drop each space as it is typed.
 * The URL follows once typing pauses, since each change reloads the fleet.
 */
function FleetSearchField({
  query,
  onUpdateSearch,
}: {
  readonly query: string | undefined;
  readonly onUpdateSearch: (patch: Partial<AgentsFleetSearch>) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A pending search must not bring the reader back to a page they left.
  const cancelOnUnmount = useCallback(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  function commit(value: string): void {
    clearTimeout(timer.current);
    const next = value.trim();
    onUpdateSearch({ q: next.length === 0 ? undefined : next });
  }

  return (
    <SearchField
      ref={cancelOnUnmount}
      label="Filter agents"
      placeholder="Filter key, name, model, branch… (/)"
      value={draft ?? query ?? ""}
      onChange={(event) => {
        const value = event.currentTarget.value;
        setDraft(value);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          commit(value);
        }, SEARCH_DELAY_MS);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (draft !== null) commit(draft);
        setDraft(null);
      }}
    />
  );
}

export function FleetFilterToolbar({
  search,
  machines,
  initiatorCounts,
  onUpdateSearch,
}: {
  readonly search: AgentsFleetSearch;
  /** Machine groups present in the loaded fleet. */
  readonly machines: readonly string[];
  readonly initiatorCounts: InitiatorCounts | undefined;
  readonly onUpdateSearch: (patch: Partial<AgentsFleetSearch>) => void;
}): React.JSX.Element {
  const initiatorFilter: InitiatorFilter = search.initiator ?? "all";
  const activeFilterCount = countActiveFilters(search);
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
      <FleetSearchField query={search.q} onUpdateSearch={onUpdateSearch} />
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
          {machineOptions(machines, search.machine).map((machine) => (
            <option key={machine} value={machine}>
              {formatMachineGroupLabel(machine)}
            </option>
          ))}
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
      {activeFilterCount > 0 ? (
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
          {`Clear filters (${String(activeFilterCount)})`}
        </Button>
      ) : null}
    </div>
  );
}
