// Types for initiator.js, for the dotfiles test suite's typecheck.

type MachineLoad = {
  cpu: number;
  memory: number;
  pressure: string | null;
  loadAvg1m: number | null;
  iowaitPct: number | null;
  diskUsedPct: number | null;
  diskFreeGb: number | null;
  inodeUsedPct: number | null;
  processCount: number | null;
  worker: object;
};

type MachineHealth = {
  level: "ok" | "warn" | "critical" | "unknown";
  badge: string | null;
  reasons: string[];
};

export function machineLoads(
  workers: readonly object[] | undefined,
  readAt: number,
  now: number,
): Record<string, MachineLoad>;
export function machineHealth(load: MachineLoad | undefined): MachineHealth;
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
