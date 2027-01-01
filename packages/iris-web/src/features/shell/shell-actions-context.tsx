import { createContext, useContext, type ReactNode } from "react";
import type { IrisProviderLimits } from "@shepherdjerred/iris-protocol/provider-limits";

export type OpenUsageOptions = {
  readonly expandGlobal?: boolean;
};

export type HeartbeatLiveState = {
  readonly running: boolean;
  readonly trigger: "scheduled" | "manual" | null;
  readonly startedAt: string | null;
};

const IDLE_HEARTBEAT: HeartbeatLiveState = {
  running: false,
  trigger: null,
  startedAt: null,
};

type ShellActionsValue = {
  readonly openApprovals: () => void;
  readonly openUsage: (options?: OpenUsageOptions) => void;
  readonly providerLimits: IrisProviderLimits | undefined;
  readonly heartbeatLive: HeartbeatLiveState;
};

const ShellActionsContext = createContext<ShellActionsValue>({
  openApprovals: () => {
    // No-op outside AppShell.
  },
  openUsage: () => {
    // No-op outside AppShell.
  },
  providerLimits: undefined,
  heartbeatLive: IDLE_HEARTBEAT,
});

export function ShellActionsProvider({
  onOpenApprovals,
  onOpenUsage,
  providerLimits,
  heartbeatLive,
  children,
}: {
  readonly onOpenApprovals: () => void;
  readonly onOpenUsage: (options?: OpenUsageOptions) => void;
  readonly providerLimits: IrisProviderLimits | undefined;
  readonly heartbeatLive: HeartbeatLiveState;
  readonly children: ReactNode;
}) {
  return (
    <ShellActionsContext.Provider
      value={{
        openApprovals: onOpenApprovals,
        openUsage: onOpenUsage,
        providerLimits,
        heartbeatLive,
      }}
    >
      {children}
    </ShellActionsContext.Provider>
  );
}

export function useOpenApprovals(): () => void {
  return useContext(ShellActionsContext).openApprovals;
}

export function useOpenUsage(): (options?: OpenUsageOptions) => void {
  return useContext(ShellActionsContext).openUsage;
}

export function useProviderLimits(): IrisProviderLimits | undefined {
  return useContext(ShellActionsContext).providerLimits;
}

export function useHeartbeatLive(): HeartbeatLiveState {
  return useContext(ShellActionsContext).heartbeatLive;
}
