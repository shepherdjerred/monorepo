export type CapacityExecution = {
  signal: AbortSignal;
  checkpoint: () => Promise<void>;
};

export async function checkpoint(execution: CapacityExecution): Promise<void> {
  execution.signal.throwIfAborted();
  await execution.checkpoint();
  execution.signal.throwIfAborted();
}

export function assertActive(execution: CapacityExecution): void {
  execution.signal.throwIfAborted();
}
