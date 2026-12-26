// Types for initiator.js, for the dotfiles test suite's typecheck.

type MachineLoad = {
  cpu: number;
  memory: number;
  pressure: string | null;
  worker: object;
};

export function machineLoads(
  workers: readonly object[] | undefined,
  readAt: number,
  now: number,
): Record<string, MachineLoad>;
export function leastBusy(
  titles: readonly string[],
  loads: Record<string, MachineLoad>,
): string | null;
export function allAtLimit(
  space: { tabs: readonly { id: string }[] },
  panes: readonly object[],
  chats: {
    argvOf: ReadonlyMap<string, readonly string[]>;
    pools?: Record<string, string>;
  },
  limits: Record<string, object>,
): boolean;
