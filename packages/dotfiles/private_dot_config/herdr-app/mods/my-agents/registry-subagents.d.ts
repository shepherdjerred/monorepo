// Types for registry-subagents.js, for the dotfiles test suite's typecheck.

export type RegistryStatus = "active" | "idle" | "blocked";
export type HerdrStatus = "working" | "idle" | "blocked";

export type RegistrySubagentRow = {
  key: string;
  name: string;
  status: RegistryStatus;
  herdrStatus: HerdrStatus;
  hcAddress: string | null;
};

export const REGISTRY_LIST_ARGS: readonly string[];

export function registryAgentItems(payload: unknown): object[] | null;

export function registrySubagents(
  terminalAddress: string,
  agents: readonly object[] | null | undefined,
  shownChildAddresses:
    | ReadonlySet<string>
    | readonly string[]
    | null
    | undefined,
): RegistrySubagentRow[];

export function continueHcBranch<T extends { lines?: readonly string[] }>(
  subs: readonly T[],
): Array<T & { lines: string[] }>;
